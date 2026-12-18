import { AsyncLocalStorage } from 'node:async_hooks';
import { readFileSync, readdirSync } from 'fs';
import { join } from 'path';
import { vi } from 'vitest';

const CONTENT_TYPES_DIR = join(__dirname, '../../../../server/src/content-types/modules/ecommerce');

/** uid -> names of attributes matching `pick`, read from the plugin's ecommerce schemas. */
function loadAttributes(pick: (a: any) => boolean): Record<string, string[]> {
  const out: Record<string, string[]> = {};
  for (const dir of readdirSync(CONTENT_TYPES_DIR)) {
    let schema: any;
    try {
      schema = JSON.parse(readFileSync(join(CONTENT_TYPES_DIR, dir, 'schema.json'), 'utf8'));
    } catch {
      continue;
    }
    out[`plugin::littlebox-strapi-suite.${schema.info.singularName}`] = Object.entries(
      schema.attributes ?? {}
    )
      .filter(([, a]: [string, any]) => pick(a))
      .map(([name]) => name);
  }
  return out;
}

const JSON_ATTRIBUTES = loadAttributes((a) => a.type === 'json');
const UNIQUE_ATTRIBUTES = loadAttributes((a) => a.unique === true);

/** Mirrors a database unique index: inserting a duplicate value fails. */
function assertUnique(uid: string, rows: any[], data: any, selfId?: number): void {
  for (const attr of UNIQUE_ATTRIBUTES[uid] ?? []) {
    const v = data?.[attr];
    if (v === null || v === undefined) continue;
    if (rows.some((r) => r.id !== selfId && r[attr] === v)) {
      throw Object.assign(new Error(`UNIQUE constraint failed: ${uid}.${attr}`), {
        code: 'SQLITE_CONSTRAINT_UNIQUE',
      });
    }
  }
}

/**
 * MariaDB/MySQL json columns carry CHECK(json_valid(col)) and Strapi passes strings through
 * unencoded, so only objects, arrays and null are safe. Mirror that strictly.
 */
function assertJsonColumns(uid: string, data: any): void {
  for (const attr of JSON_ATTRIBUTES[uid] ?? []) {
    if (!data || !(attr in data)) continue;
    const v = data[attr];
    if (v === null || v === undefined || typeof v === 'object') continue;
    throw new Error(`CONSTRAINT ${uid}.${attr} failed: json column needs an object, array or null`);
  }
}

const ISO_DATE = /^\d{4}-\d{2}-\d{2}T/;
const RANGE_OPS: [string, (a: any, b: any) => boolean][] = [
  ['$lt', (a, b) => a < b],
  ['$lte', (a, b) => a <= b],
  ['$gt', (a, b) => a > b],
  ['$gte', (a, b) => a >= b],
];

/**
 * relation name -> [target uid, foreign key on target] (oneToMany), or
 * [target uid, column on this row holding the target id, 'manyToOne'], or
 * [target uid, join table name, 'manyToMany'] (declare it on both sides with the same join table).
 */
export type FakeRelations = Record<
  string,
  Record<string, [string, string] | [string, string, 'manyToOne' | 'manyToMany']>
>;

/**
 * In-memory stand-in for the Strapi Query Engine (`strapi.db`), covering the subset the
 * e-commerce services use. `transaction` restores every table when the callback throws.
 * `metadata.get(uid).tableName` is the uid itself, so `connection(tableName)` (a tiny knex-like
 * builder: `.where({ id }).where(col, '>=', n).increment|decrement(col, n).transacting(trx)`, or
 * `.select({ alias: col }).forUpdate().first().transacting(trx)`) reaches the same rows; columns
 * are the attribute names.
 */
export function createFakeDb(
  uids: string[],
  relations: FakeRelations = {},
  options: { enforceUnique?: string[] } = {}
) {
  const enforced = new Set(options.enforceUnique ?? []);
  const checkUnique = (uid: string, data: any, selfId?: number) => {
    if (enforced.has(uid)) assertUnique(uid, tables[uid], data, selfId);
  };
  const tables: Record<string, any[]> = Object.fromEntries(uids.map((u) => [u, []]));
  const seq: Record<string, number> = {};
  /** join table -> links, each `{ [uid]: id }` for both sides. */
  let joins: Record<string, Record<string, number>[]> = {};
  const linkedIds = (uid: string, id: number, rel: [string, string, string]): number[] =>
    (joins[rel[1]] ?? []).filter((l) => l[uid] === id).map((l) => l[rel[0]]);
  const idOf = (v: any): number => (v && typeof v === 'object' ? v.id : v);
  /** Applies `{ connect, disconnect, set }` for every manyToMany relation and strips them from `data`. */
  const splitManyToMany = (uid: string, data: any): { data: any; apply: (id: number) => void } => {
    const plain = { ...data };
    const ops: [[string, string, string], any][] = [];
    for (const [key, rel] of Object.entries(relations[uid] ?? {})) {
      if (rel[2] !== 'manyToMany' || !(key in plain)) continue;
      ops.push([rel as [string, string, string], plain[key]]);
      delete plain[key];
    }
    const apply = (id: number) => {
      for (const [rel, op] of ops) {
        const links = (joins[rel[1]] ??= []);
        const remove = (target: number) => {
          joins[rel[1]] = joins[rel[1]].filter((l) => !(l[uid] === id && l[rel[0]] === target));
        };
        if (op?.set) {
          joins[rel[1]] = links.filter((l) => l[uid] !== id);
          for (const t of op.set) joins[rel[1]].push({ [uid]: id, [rel[0]]: idOf(t) });
        }
        for (const t of op?.disconnect ?? []) remove(idOf(t));
        for (const t of op?.connect ?? []) {
          remove(idOf(t));
          joins[rel[1]].push({ [uid]: id, [rel[0]]: idOf(t) });
        }
      }
    };
    return { data: plain, apply };
  };
  const comparable = (v: any) =>
    v instanceof Date ? v.getTime() : typeof v === 'string' && ISO_DATE.test(v) ? Date.parse(v) : v;
  const isOp = (o: any) =>
    o && typeof o === 'object' && Object.keys(o).some((k) => k.startsWith('$'));

  const match = (uid: string, row: any, where: any = {}): boolean =>
    Object.entries(where).every(([key, cond]: [string, any]) => {
      if (key === '$or') return cond.some((w: any) => match(uid, row, w));
      const rel = relations[uid]?.[key];
      if (rel) {
        if (rel[2] === 'manyToOne') {
          return tables[rel[0]].some((r) => r.id === row[rel[1]] && match(rel[0], r, cond));
        }
        if (rel[2] === 'manyToMany') {
          const ids = linkedIds(uid, row.id, rel as [string, string, string]);
          return tables[rel[0]].some((r) => ids.includes(r.id) && match(rel[0], r, cond));
        }
        return tables[rel[0]].some((r) => r[rel[1]] === row.id && match(rel[0], r, cond));
      }
      const value = key === 'id' ? row.id : row[key];
      if (isOp(cond)) {
        if ('$in' in cond) return cond.$in.includes(value);
        if ('$null' in cond) return (value === null || value === undefined) === cond.$null;
        // SQL semantics: `<>` never matches NULL.
        if ('$ne' in cond) return value !== null && value !== undefined && value !== cond.$ne;
        if ('$startsWith' in cond) return typeof value === 'string' && value.startsWith(cond.$startsWith);
        const ranges = RANGE_OPS.filter(([op]) => op in cond);
        if (ranges.length > 0) {
          // SQL semantics: comparisons with NULL never match; every operator applies (AND).
          // Dates compare by instant.
          if (value === null || value === undefined) return false;
          if (Object.keys(cond).length !== ranges.length) throw new Error('unsupported op');
          return ranges.every(([op, cmp]) => cmp(comparable(value), comparable(cond[op])));
        }
        if ('$eqi' in cond)
          return typeof value === 'string' && value.toLowerCase() === String(cond.$eqi).toLowerCase();
        if ('$containsi' in cond)
          return String(value ?? '')
            .toLowerCase()
            .includes(cond.$containsi.toLowerCase());
        throw new Error('unsupported op');
      }
      if (cond && typeof cond === 'object') return match(uid, { id: value }, cond);
      return value === cond;
    });

  const populate = (uid: string, row: any, pop: any): any => {
    if (!pop) return { ...row };
    const out = { ...row };
    for (const [key, spec] of Object.entries(pop) as [string, any][]) {
      // A relation a test does not declare (e.g. product options in tests that never use them)
      // populates as absent instead of failing.
      if (!relations[uid]?.[key]) continue;
      const [target, fk, kind] = relations[uid][key];
      const nested = spec === true ? null : spec.populate;
      if (kind === 'manyToOne') {
        const r = tables[target].find((x) => x.id === row[fk]);
        out[key] = r ? populate(target, r, nested) : null;
        continue;
      }
      if (kind === 'manyToMany') {
        const ids = linkedIds(uid, row.id, relations[uid][key] as [string, string, string]);
        out[key] = tables[target]
          .filter((r) => ids.includes(r.id))
          .map((r) => populate(target, r, nested));
        continue;
      }
      out[key] = tables[target]
        .filter((r) => r[fk] === row.id)
        .map((r) => populate(target, r, spec === true ? null : spec.populate));
    }
    return out;
  };

  const sort = (rows: any[], orderBy: any): any[] => {
    if (!orderBy) return rows;
    const specs: [string, string][] = (Array.isArray(orderBy) ? orderBy : [orderBy]).flatMap(
      (o: any) => Object.entries(o) as [string, string][]
    );
    return [...rows].sort((a, b) => {
      for (const [field, dir] of specs) {
        const av = a[field] ?? 0;
        const bv = b[field] ?? 0;
        if (av !== bv) return (av < bv ? -1 : 1) * (dir === 'desc' ? -1 : 1);
      }
      return 0;
    });
  };

  /** Deleting a row removes its many-to-many links, as the join tables' cascades do. */
  const dropLinks = (uid: string, ids: number[]) => {
    for (const t of Object.keys(joins)) joins[t] = joins[t].filter((l) => !(l[uid] !== undefined && ids.includes(l[uid])));
  };

  const query = (uid: string) => ({
    findMany: async (p: any = {}) => {
      let rows = sort(
        tables[uid].filter((r) => match(uid, r, p.where)),
        p.orderBy
      );
      if (p.offset !== undefined || p.limit !== undefined) {
        const offset = p.offset ?? 0;
        rows = rows.slice(offset, offset + (p.limit ?? rows.length));
      }
      return rows.map((r) => populate(uid, r, p.populate));
    },
    findOne: async (p: any = {}) => {
      const r = tables[uid].find((x) => match(uid, x, p.where));
      return r ? populate(uid, r, p.populate) : null;
    },
    count: async (p: any = {}) => tables[uid].filter((r) => match(uid, r, p.where)).length,
    /** Strapi's `createMany`: plain rows only (no relations), `{ count }`. */
    createMany: async ({ data: list }: any) => {
      for (const data of list) {
        assertJsonColumns(uid, data);
        checkUnique(uid, data);
        seq[uid] = (seq[uid] ?? 0) + 1;
        tables[uid].push({ id: seq[uid], ...data });
      }
      return { count: list.length };
    },
    create: async ({ data: input }: any) => {
      const { data, apply } = splitManyToMany(uid, input);
      assertJsonColumns(uid, data);
      checkUnique(uid, data);
      seq[uid] = (seq[uid] ?? 0) + 1;
      const row = { id: seq[uid], ...data };
      tables[uid].push(row);
      apply(row.id);
      return { ...row };
    },
    update: async ({ where, data: input }: any) => {
      const { data, apply } = splitManyToMany(uid, input);
      assertJsonColumns(uid, data);
      const r = tables[uid].find((x) => match(uid, x, where));
      if (!r) return null;
      checkUnique(uid, data, r.id);
      Object.assign(r, data);
      apply(r.id);
      return { ...r };
    },
    updateMany: async ({ where, data: input }: any) => {
      const { data, apply } = splitManyToMany(uid, input);
      assertJsonColumns(uid, data);
      const rows = tables[uid].filter((x) => match(uid, x, where));
      rows.forEach((r) => {
        Object.assign(r, data);
        apply(r.id);
      });
      return { count: rows.length };
    },
    delete: async ({ where }: any) => {
      const i = tables[uid].findIndex((x) => match(uid, x, where));
      if (i >= 0) {
        dropLinks(uid, [tables[uid][i].id]);
        tables[uid].splice(i, 1);
      }
    },
    deleteMany: async ({ where }: any) => {
      const before = tables[uid].length;
      dropLinks(uid, tables[uid].filter((x) => match(uid, x, where)).map((x) => x.id));
      tables[uid] = tables[uid].filter((x) => !match(uid, x, where));
      return { count: before - tables[uid].length };
    },
  });

  /** The trx handed to transaction callbacks; `connection` calls record what they ran with. */
  const trx = { fakeTrx: true };
  const increments: { table: string; where: any; column: string; amount: number; trx: any }[] = [];
  /** `forUpdate()` reads, in the order they ran. */
  const locks: { table: string; where: any; trx: any }[] = [];

  const COMPARE: Record<string, (a: any, b: any) => boolean> = {
    '=': (a, b) => a === b,
    '>=': (a, b) => a >= b,
    '>': (a, b) => a > b,
    '<=': (a, b) => a <= b,
    '<': (a, b) => a < b,
  };

  const connection = (table: string) => {
    if (!tables[table]) throw new Error(`unknown table ${table}`);
    const state: {
      where: any;
      compares: [string, string, any][];
      column?: string;
      amount?: number;
      trx?: any;
      select?: Record<string, string> | null;
      forUpdate?: boolean;
      first?: boolean;
    } = { where: {}, compares: [] };
    const run = () => {
      const rows = tables[table].filter(
        (r) =>
          match(table, r, state.where) &&
          state.compares.every(([col, op, v]) => COMPARE[op](r[col] ?? 0, v))
      );
      if (state.first) {
        if (state.forUpdate) locks.push({ table, where: state.where, trx: state.trx });
        const r = rows[0];
        if (!r) return undefined;
        if (!state.select) return { ...r };
        return Object.fromEntries(Object.entries(state.select).map(([alias, col]) => [alias, r[col]]));
      }
      if (state.column === undefined) throw new Error('only increment/decrement or first() is supported');
      rows.forEach((r) => {
        r[state.column as string] = (r[state.column as string] ?? 0) + (state.amount as number);
      });
      increments.push({
        table,
        where: state.where,
        column: state.column,
        amount: state.amount as number,
        trx: state.trx,
      });
      return rows.length;
    };
    const builder: any = {
      where(w: any, op?: string, value?: any) {
        if (typeof w === 'string') {
          if (!COMPARE[op as string]) throw new Error(`unsupported operator ${op}`);
          state.compares.push([w, op as string, value]);
        } else {
          state.where = { ...state.where, ...w };
        }
        return builder;
      },
      /** `select({ alias: column })` or `select('a', 'b')`. */
      select(...cols: any[]) {
        state.select =
          cols.length === 1 && typeof cols[0] === 'object'
            ? { ...cols[0] }
            : Object.fromEntries(cols.map((c: string) => [c, c]));
        return builder;
      },
      forUpdate() {
        state.forUpdate = true;
        return builder;
      },
      first(...cols: string[]) {
        if (cols.length) builder.select(...cols);
        state.first = true;
        return builder;
      },
      increment(column: string, amount: number) {
        state.column = column;
        state.amount = amount;
        return builder;
      },
      decrement(column: string, amount: number) {
        state.column = column;
        state.amount = -amount;
        return builder;
      },
      transacting(t: any) {
        state.trx = t;
        return builder;
      },
      then(resolve: any, reject: any) {
        return Promise.resolve().then(run).then(resolve, reject);
      },
    };
    return builder;
  };

  const metadata = { get: (uid: string) => ({ tableName: uid }) };

  /**
   * Nesting as Strapi's: an inner `transaction` joins the outer one, and `onCommit` / `onRollback`
   * callbacks run (not awaited) only when the outermost transaction commits / rolls back.
   */
  const txContext = new AsyncLocalStorage<{ commit: (() => void)[]; rollback: (() => void)[] }>();
  const inTransaction = () => !!txContext.getStore();

  const transaction = vi.fn(async (cb: (ctx: any) => Promise<any>) => {
    const outer = txContext.getStore();
    const store = outer ?? { commit: [], rollback: [] };
    const snapshot = JSON.stringify({ tables, joins });
    try {
      const result = await txContext.run(store, () =>
        cb({
          trx,
          onCommit: (fn: () => void) => store.commit.push(fn),
          onRollback: (fn: () => void) => store.rollback.push(fn),
        })
      );
      if (!outer) {
        store.rollback = [];
        store.commit.splice(0).forEach((fn) => fn());
      }
      return result;
    } catch (e) {
      const restored = JSON.parse(snapshot);
      for (const k of Object.keys(tables)) tables[k] = restored.tables[k];
      joins = restored.joins;
      if (!outer) {
        store.commit = [];
        store.rollback.splice(0).forEach((fn) => fn());
      }
      throw e;
    }
  });

  return { tables, query, transaction, inTransaction, connection, metadata, trx, increments, locks };
}
