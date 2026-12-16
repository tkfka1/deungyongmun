import { createHash } from 'node:crypto';
import { copyFileSync, existsSync } from 'node:fs';
import { Connection, Database, type LbugValue, type QueryResult } from '@ladybugdb/core';
import { DEFAULT_CAREER_CATEGORIES, type CareerCategory, type CareerDraft, type CareerGraph } from '../../shared/career.js';

const schema = [
  'CREATE NODE TABLE IF NOT EXISTS CareerItem(id STRING PRIMARY KEY, kind STRING, name STRING)',
  'CREATE NODE TABLE IF NOT EXISTS CareerMemo(id STRING PRIMARY KEY, text STRING)',
  'CREATE REL TABLE IF NOT EXISTS Describes(FROM CareerMemo TO CareerItem, detail STRING)',
  'CREATE REL TABLE IF NOT EXISTS CareerLink(FROM CareerItem TO CareerItem, label STRING)',
  'CREATE NODE TABLE IF NOT EXISTS CareerCategory(id STRING PRIMARY KEY, name STRING)',
  'CREATE NODE TABLE IF NOT EXISTS CareerItemEdit(id STRING PRIMARY KEY, categoryId STRING, name STRING, comment STRING)',
];
const key = (value: string) => createHash('sha256').update(value).digest('hex');
const itemId = (item: Pick<CareerDraft['items'][number], 'kind' | 'name'>) =>
  key(item.kind + ':' + item.name.normalize('NFKC').toLowerCase().replace(/\s+/g, ' '));

function query(c: Connection, cypher: string, params?: Record<string, LbugValue>) {
  const result = params ? c.executeSync(c.prepareSync(cypher), params) : c.querySync(cypher);
  if (Array.isArray(result)) throw new Error('Expected a single graph query');
  return result;
}

function write(c: Connection, cypher: string, params?: Record<string, LbugValue>) {
  query(c, cypher, params).close();
}

function read<T>(result: QueryResult): T {
  try {
    return result.getAllSync() as T;
  } finally {
    result.close();
  }
}

export function careerGraph<T>(path: string, work: (c: Connection) => T): T {
  const db = new Database(path, 64 * 1024 * 1024);
  const c = new Connection(db, 2);
  try {
    for (const statement of schema) write(c, statement);
    return work(c);
  } finally {
    c.closeSync();
    db.closeSync();
  }
}

export function copyCareerGraph(sourceStorePath: string, targetStorePath: string): void {
  const source = sourceStorePath + '.career.lbug';
  if (!existsSync(source)) return;
  careerGraph(source, (connection) => write(connection, 'CHECKPOINT'));
  copyFileSync(source, targetStorePath + '.career.lbug');
}

export function profileGraph(storePath: string): CareerGraph {
  const path = storePath + '.career.lbug';
  return existsSync(path) ? careerGraph(path, readGraph) : { items: [], links: [], categories: DEFAULT_CAREER_CATEGORIES };
}

export function readCategories(c: Connection): CareerCategory[] {
  const saved = new Map(
    read<Array<{ id: string; name: string }>>(query(c, 'MATCH (category:CareerCategory) RETURN category.id AS id, category.name AS name ORDER BY name')).map(
      ({ id, name }) => [id, name],
    ),
  );
  const defaults = DEFAULT_CAREER_CATEGORIES.map((category) => {
    const name = saved.get(category.id) ?? category.name;
    saved.delete(category.id);
    return { ...category, name };
  });
  return [...defaults, ...Array.from(saved, ([id, name]): CareerCategory => ({ id, name, kind: 'custom' }))];
}

export function saveCategory(c: Connection, id: string, name: string): void {
  write(c, 'MERGE (category:CareerCategory {id: $id}) SET category.name = $name', { id, name });
}

export function saveItemEdit(c: Connection, id: string, categoryId: string, name: string, comment: string): boolean {
  return (
    read<unknown[]>(
      query(
        c,
        `MATCH (item:CareerItem {id: $id})
       MERGE (edit:CareerItemEdit {id: item.id})
       SET edit.categoryId = $categoryId, edit.name = $name, edit.comment = $comment
       RETURN item.id AS id`,
        { id, categoryId, name, comment },
      ),
    ).length > 0
  );
}

export function readGraph(c: Connection): CareerGraph {
  const categories = readCategories(c);
  const byId = new Map(categories.map((category) => [category.id, category]));
  const items = read<Array<{ id: string; categoryId: string; name: string; comment: string; details: string[] }>>(
    query(
      c,
      `MATCH (:CareerMemo)-[description:Describes]->(item:CareerItem)
       OPTIONAL MATCH (edit:CareerItemEdit {id: item.id})
       RETURN item.id AS id, coalesce(edit.categoryId, item.kind) AS categoryId, coalesce(edit.name, item.name) AS name,
        coalesce(edit.comment, '') AS comment, collect(DISTINCT description.detail) AS details
       ORDER BY categoryId, name`,
    ),
  ).map(({ details, ...item }) => {
    const category = byId.get(item.categoryId);
    return { ...item, kind: category?.kind ?? 'custom', categoryName: category?.name ?? item.categoryId, detail: details.filter(Boolean).join('\n') };
  });
  const ids = new Set(items.map((i) => i.id));
  const links = read<CareerGraph['links']>(
    query(c, 'MATCH (a:CareerItem)-[link:CareerLink]->(b:CareerItem) RETURN a.id AS from, b.id AS to, link.label AS label ORDER BY from, to, label'),
  ).filter((link) => ids.has(link.from) && ids.has(link.to));
  return { items, links, categories };
}

export function saveMemo(c: Connection, text: string, draft: CareerDraft): void {
  const memoId = key(text);
  const existing = new Map(readGraph(c).items.map((item) => [itemId({ kind: item.categoryId, name: item.name }), item.id]));
  const ids = draft.items.map((item) => {
    const key = itemId(item);
    return existing.get(key) ?? key;
  });
  const entries = new Map<string, CareerDraft['items'][number] & { id: string }>();
  for (const [index, item] of draft.items.entries()) {
    const id = ids[index]!;
    const previous = entries.get(id);
    entries.set(id, previous ? { ...previous, detail: item.detail } : { id, ...item });
  }
  const links = new Map<string, { fromId: string; toId: string; label: string }>();
  for (const { from, to, label } of draft.links) {
    const fromId = ids[from]!;
    const toId = ids[to]!;
    if (fromId === toId) continue;
    links.set(JSON.stringify([fromId, toId, label]), { fromId, toId, label });
  }
  write(c, 'BEGIN TRANSACTION');
  try {
    write(c, 'MERGE (m:CareerMemo {id: $id}) ON CREATE SET m.text = $text', { id: memoId, text });
    write(
      c,
      `UNWIND CAST($entries AS STRUCT(id STRING, kind STRING, name STRING, detail STRING)[]) AS item
       MERGE (i:CareerItem {id: item.id}) ON CREATE SET i.kind = item.kind, i.name = item.name
       WITH i, item MATCH (m:CareerMemo {id: $memoId})
       MERGE (m)-[d:Describes]->(i) SET d.detail = item.detail`,
      { entries: Array.from(entries.values()), memoId },
    );
    if (links.size) {
      write(
        c,
        `UNWIND CAST($links AS STRUCT(fromId STRING, toId STRING, label STRING)[]) AS link
         MATCH (a:CareerItem {id: link.fromId}), (b:CareerItem {id: link.toId})
         MERGE (a)-[:CareerLink {label: link.label}]->(b)`,
        { links: Array.from(links.values()) },
      );
    }
    write(c, 'COMMIT');
  } catch (err) {
    try {
      write(c, 'ROLLBACK');
    } catch (rollbackError) {
      if (!(rollbackError instanceof Error) || !rollbackError.message.includes('No active transaction')) {
        throw new AggregateError([err, rollbackError], 'Failed to save and roll back career records');
      }
    }
    throw err;
  }
}
