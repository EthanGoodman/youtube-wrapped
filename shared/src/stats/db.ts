/**
 * A thin wrapper over an in-memory SQLite database (sql.js), so the stats can run the same SQL as the
 * Python app, in the browser, on the person's own data.
 */
import type { BindParams, Database, SqlValue } from "sql.js";

export type Value = number | string | null;
export type Row = Record<string, Value>;
export type Params = readonly Value[];

function bind(params: Params): BindParams {
  return params as SqlValue[];
}

export class Db {
  constructor(readonly raw: Database) {}

  /** Rows as objects (like sqlite3.Row / dict(row) in Python). */
  rows<T = Row>(sql: string, params: Params = []): T[] {
    const stmt = this.raw.prepare(sql);
    try {
      stmt.bind(bind(params));
      const out: T[] = [];
      while (stmt.step()) out.push(stmt.getAsObject() as T);
      return out;
    } finally {
      stmt.free();
    }
  }

  /** Rows as positional arrays (like tuple unpacking in Python). */
  tuples(sql: string, params: Params = []): Value[][] {
    const stmt = this.raw.prepare(sql);
    try {
      stmt.bind(bind(params));
      const out: Value[][] = [];
      while (stmt.step()) out.push(stmt.get() as Value[]);
      return out;
    } finally {
      stmt.free();
    }
  }

  one(sql: string, params: Params = []): Value[] | undefined {
    return this.tuples(sql, params)[0];
  }

  oneRow<T = Row>(sql: string, params: Params = []): T | undefined {
    return this.rows<T>(sql, params)[0];
  }

  value(sql: string, params: Params = []): Value {
    return this.one(sql, params)?.[0] ?? null;
  }

  run(sql: string, params: Params = []): void {
    this.raw.run(sql, bind(params));
  }

  /** Many rows through one prepared statement. */
  runMany(sql: string, rows: Iterable<Params>): void {
    const stmt = this.raw.prepare(sql);
    try {
      for (const r of rows) stmt.run(bind(r));
    } finally {
      stmt.free();
    }
  }

  /**
   * Bulk insert: the rows go across as one JSON string and SQLite unpacks them (json_each), which is many
   * times faster in WebAssembly than binding row by row.
   */
  insertRows(table: string, columns: readonly string[], rows: readonly Params[]): void {
    if (!rows.length) return;
    const picks = columns.map((_, i) => `value->>${i}`).join(", ");
    this.run(`INSERT INTO ${table} (${columns.join(", ")}) SELECT ${picks} FROM json_each(?)`, [JSON.stringify(rows)]);
  }

  exec(script: string): void {
    this.raw.exec(script);
  }

  hasTable(name: string): boolean {
    return this.one("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?", [name]) !== undefined;
  }

  getMeta(key: string): string | null {
    return this.hasTable("meta") ? (this.value("SELECT value FROM meta WHERE key = ?", [key]) as string | null) : null;
  }

  setMeta(key: string, value: string): void {
    this.run("INSERT INTO meta(key, value) VALUES(?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value", [key, value]);
  }
}

export const num = (v: Value | undefined): number => (typeof v === "number" ? v : 0);
export const str = (v: Value | undefined): string | null => (typeof v === "string" ? v : v == null ? null : String(v));
