import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { Connection, Database, type QueryResult } from '@ladybugdb/core';
import type { CareerDraft, CareerGraph, CareerItem } from '../../shared/career.js';

const schema = [
  'CREATE NODE TABLE IF NOT EXISTS CareerItem(id STRING PRIMARY KEY, kind STRING, name STRING)',
  'CREATE NODE TABLE IF NOT EXISTS CareerMemo(id STRING PRIMARY KEY, text STRING)',
  'CREATE REL TABLE IF NOT EXISTS Describes(FROM CareerMemo TO CareerItem, detail STRING)',
  'CREATE REL TABLE IF NOT EXISTS CareerLink(FROM CareerItem TO CareerItem, label STRING)',
];
const key = (value: string) => createHash('sha256').update(value).digest('hex');
const itemId = (item: CareerItem) => key(item.kind + ':' + item.name.normalize('NFKC').toLowerCase().replace(/\s+/g, ' '));

function query(c: Connection, cypher: string, params?: Record<string, string>) {
  const result = params ? c.executeSync(c.prepareSync(cypher), params) : c.querySync(cypher);
  if (Array.isArray(result)) throw new Error('Expected a single graph query');
  return result;
}

function write(c: Connection, cypher: string, params?: Record<string, string>) {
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

export function profileGraph(storePath: string): CareerGraph {
  const path = storePath + '.career.lbug';
  return existsSync(path) ? careerGraph(path, readGraph) : { items: [], links: [] };
}

export function readGraph(c: Connection): CareerGraph {
  const items = read<Array<{ id: string; kind: CareerItem['kind']; name: string; details: string[] }>>(
    query(
      c,
      `MATCH (:CareerMemo)-[description:Describes]->(item:CareerItem)
      RETURN item.id AS id, item.kind AS kind, item.name AS name, collect(DISTINCT description.detail) AS details
      ORDER BY kind, name LIMIT 500`,
    ),
  ).map(({ details, ...item }) => ({ ...item, detail: details.filter(Boolean).join('\n') }));
  const ids = new Set(items.map((i) => i.id));
  const links = read<CareerGraph['links']>(
    query(c, 'MATCH (a:CareerItem)-[link:CareerLink]->(b:CareerItem) RETURN a.id AS from, b.id AS to, link.label AS label ORDER BY from, to, label'),
  ).filter((link) => ids.has(link.from) && ids.has(link.to));
  return { items, links };
}

export function saveMemo(c: Connection, text: string, draft: CareerDraft): void {
  const memoId = key(text);
  const ids = draft.items.map(itemId);
  write(c, 'BEGIN TRANSACTION');
  try {
    write(c, 'MERGE (m:CareerMemo {id: $id}) ON CREATE SET m.text = $text', { id: memoId, text });
    for (const [index, item] of draft.items.entries()) {
      const id = ids[index]!;
      write(
        c,
        `MERGE (i:CareerItem {id: $id}) ON CREATE SET i.kind = $kind, i.name = $name
         WITH i MATCH (m:CareerMemo {id: $memoId})
         MERGE (m)-[d:Describes]->(i) SET d.detail = $detail`,
        { id, memoId, ...item },
      );
    }
    for (const link of draft.links) {
      const from = ids[link.from]!;
      const to = ids[link.to]!;
      if (from === to) continue;
      write(c, 'MATCH (a:CareerItem {id: $from}), (b:CareerItem {id: $to}) MERGE (a)-[:CareerLink {label: $label}]->(b)', {
        from,
        to,
        label: link.label,
      });
    }
    write(c, 'COMMIT');
  } catch (err) {
    write(c, 'ROLLBACK');
    throw err;
  }
}
