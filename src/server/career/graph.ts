import { createHash, randomUUID } from 'node:crypto';
import { copyFileSync, existsSync } from 'node:fs';
import { Connection, Database, type LbugValue, type QueryResult } from '@ladybugdb/core';
import {
  DEFAULT_CAREER_CATEGORIES,
  type CareerCategory,
  type CareerDraft,
  type CareerGraph,
  type CareerItemPayload,
  type SavedCareerItem,
} from '../../shared/career.js';

const schema = [
  'CREATE NODE TABLE IF NOT EXISTS CareerItem(id STRING PRIMARY KEY, kind STRING, name STRING)',
  'CREATE NODE TABLE IF NOT EXISTS CareerMemo(id STRING PRIMARY KEY, text STRING)',
  'CREATE REL TABLE IF NOT EXISTS Describes(FROM CareerMemo TO CareerItem, detail STRING)',
  'CREATE REL TABLE IF NOT EXISTS CareerLink(FROM CareerItem TO CareerItem, label STRING)',
  'CREATE NODE TABLE IF NOT EXISTS CareerCategory(id STRING PRIMARY KEY, name STRING)',
  'CREATE NODE TABLE IF NOT EXISTS CareerItemEdit(id STRING PRIMARY KEY, categoryId STRING, name STRING, comment STRING)',
  'ALTER TABLE CareerItemEdit ADD IF NOT EXISTS detail STRING',
  'ALTER TABLE CareerItemEdit ADD IF NOT EXISTS startAt STRING',
  'ALTER TABLE CareerItemEdit ADD IF NOT EXISTS endAt STRING',
  'ALTER TABLE CareerItemEdit ADD IF NOT EXISTS ongoing BOOL',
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

function transaction(c: Connection, work: () => void) {
  write(c, 'BEGIN TRANSACTION');
  try {
    work();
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

type StoredLink = { fromId: string; toId: string; label: string };

function mergeLinks(c: Connection, links: StoredLink[]) {
  if (!links.length) return;
  write(
    c,
    `UNWIND CAST($links AS STRUCT(fromId STRING, toId STRING, label STRING)[]) AS link
     MATCH (a:CareerItem {id: link.fromId}), (b:CareerItem {id: link.toId})
     MERGE (a)-[:CareerLink {label: link.label}]->(b)`,
    { links },
  );
}

export function saveItem(c: Connection, previous: SavedCareerItem | undefined, input: CareerItemPayload): string {
  const id = previous?.id ?? randomUUID();
  const { categoryId, name, comment } = input;
  const period = input.period === undefined ? previous?.period : input.period;
  const original = previous?.originalDetail ?? previous?.detail;
  const manual = input.detail === undefined ? (previous?.originalDetail !== undefined ? previous.detail : null) : input.detail;
  transaction(c, () => {
    if (!previous) {
      // 직접 입력한 첫 내용도 메모 원문으로 남겨 나중에 수정분을 되돌릴 수 있게 한다.
      write(
        c,
        `CREATE (memo:CareerMemo {id: $memoId, text: $name}),
                (item:CareerItem {id: $id, kind: $categoryId, name: $name}),
                (memo)-[:Describes {detail: $detail}]->(item)`,
        { id, memoId: randomUUID(), categoryId, name, detail: input.detail ?? '' },
      );
    }
    write(
      c,
      `MERGE (edit:CareerItemEdit {id: $id})
       SET edit.categoryId = $categoryId, edit.name = $name, edit.comment = $comment,
           edit.detail = $detail, edit.startAt = $startAt, edit.endAt = $endAt, edit.ongoing = $ongoing`,
      {
        id,
        categoryId,
        name,
        comment,
        detail: previous && manual !== original ? manual : null,
        // NULL은 자동 추정, 빈 문자열은 사용자가 추정된 날짜를 지운 경우다.
        startAt: period?.start ?? null,
        endAt: period?.end ?? null,
        ongoing: period?.ongoing ?? null,
      },
    );
    if (input.links !== undefined) {
      if (previous) write(c, 'MATCH (:CareerItem {id: $id})-[r:CareerLink]->(:CareerItem) DELETE r', { id });
      mergeLinks(
        c,
        input.links.map(({ to, label }) => ({ fromId: id, toId: to, label })),
      );
    }
  });
  return id;
}

export function readGraph(c: Connection): CareerGraph {
  const categories = readCategories(c);
  const byId = new Map(categories.map((category) => [category.id, category]));
  const items = read<
    Array<{
      id: string;
      categoryId: string;
      name: string;
      comment: string;
      details: string[];
      manual: string | null;
      startAt: string | null;
      endAt: string | null;
      ongoing: boolean | null;
    }>
  >(
    query(
      c,
      `MATCH (:CareerMemo)-[description:Describes]->(item:CareerItem)
       OPTIONAL MATCH (edit:CareerItemEdit {id: item.id})
       RETURN item.id AS id, coalesce(edit.categoryId, item.kind) AS categoryId, coalesce(edit.name, item.name) AS name,
        coalesce(edit.comment, '') AS comment, edit.detail AS manual, edit.startAt AS startAt,
        edit.endAt AS endAt, edit.ongoing AS ongoing, collect(DISTINCT description.detail) AS details
       ORDER BY categoryId, name`,
    ),
  ).map(({ details, manual, startAt, endAt, ongoing, ...item }) => {
    const category = byId.get(item.categoryId);
    // DB의 집계 순서가 바뀌어도 날짜로 시작하는 원문이 먼저 오도록 메모 단위로 정렬한다.
    const originalDetail = details
      .filter(Boolean)
      .sort((a, b) => Number(/^\d{4}/.test(b)) - Number(/^\d{4}/.test(a)) || a.localeCompare(b, 'ko'))
      .join('\n');
    return {
      ...item,
      kind: category?.kind ?? 'custom',
      categoryName: category?.name ?? item.categoryId,
      detail: manual ?? originalDetail,
      ...(manual !== null ? { originalDetail } : {}),
      ...(startAt !== null ? { period: { start: startAt, end: endAt ?? '', ongoing: ongoing ?? false } } : {}),
    };
  });
  const ids = new Set(items.map((i) => i.id));
  const links = read<CareerGraph['links']>(
    query(c, 'MATCH (a:CareerItem)-[link:CareerLink]->(b:CareerItem) RETURN a.id AS from, b.id AS to, link.label AS label ORDER BY from, to, label'),
  ).filter((link) => ids.has(link.from) && ids.has(link.to));
  return { items, links, categories };
}

export function saveMemo(c: Connection, text: string, draft: CareerDraft, mode: 'edit' | 'append' = 'edit'): string[] {
  // 에이전트는 메모를 추가만 한다. 같은 원문을 다시 정리해도 저장된 원문 설명을 덮어쓰지 않는다.
  const memoId = mode === 'append' ? 'agent:' + key(JSON.stringify([text, draft])) : key(text);
  const saved = readGraph(c).items;
  const existing = new Map(saved.map((item) => [itemId({ kind: item.categoryId, name: item.name }), item.id]));
  const used = new Set(saved.map((item) => item.id));
  const ids = draft.items.map((item) => {
    const key = itemId(item);
    // 이름을 바꾼 뒤 이전 이름을 재사용해도 두 기록을 섞지 않는다.
    if (!existing.has(key)) existing.set(key, used.has(key) ? randomUUID() : key);
    return existing.get(key)!;
  });
  const entries = new Map<string, CareerDraft['items'][number] & { id: string }>();
  for (const [index, item] of draft.items.entries()) {
    const id = ids[index]!;
    const previous = entries.get(id);
    entries.set(id, previous ? { ...previous, detail: item.detail } : { id, ...item });
  }
  const links = new Map<string, StoredLink>();
  for (const { from, to, label } of draft.links) {
    const fromId = ids[from]!;
    const toId = ids[to]!;
    if (fromId === toId) continue;
    links.set(JSON.stringify([fromId, toId, label]), { fromId, toId, label });
  }
  transaction(c, () => {
    write(c, 'MERGE (m:CareerMemo {id: $id}) ON CREATE SET m.text = $text', { id: memoId, text });
    write(
      c,
      `UNWIND CAST($entries AS STRUCT(id STRING, kind STRING, name STRING, detail STRING)[]) AS item
       MERGE (i:CareerItem {id: item.id}) ON CREATE SET i.kind = item.kind, i.name = item.name
       WITH i, item MATCH (m:CareerMemo {id: $memoId})
       MERGE (m)-[d:Describes]->(i) SET d.detail = item.detail`,
      { entries: Array.from(entries.values()), memoId },
    );
    mergeLinks(c, Array.from(links.values()));
  });
  return ids;
}
