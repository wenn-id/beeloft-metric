import { DatabaseSync } from 'node:sqlite';
import type { D1DatabaseLike, D1PreparedStatementLike } from '../types.js';

export function extractCookie(setCookieHeader: string | string[] | undefined): string {
  if (!setCookieHeader) return '';
  const list = Array.isArray(setCookieHeader) ? setCookieHeader : [setCookieHeader];
  return list.map((item) => item.split(';')[0]).join('; ');
}

export function createSqliteD1Adapter(): { db: D1DatabaseLike; sqlite: DatabaseSync } {
  const sqlite = new DatabaseSync(':memory:');

  class SqlitePrepared implements D1PreparedStatementLike {
    private params: unknown[] = [];

    constructor(private readonly sql: string) {}

    bind(...values: unknown[]): D1PreparedStatementLike {
      const next = new SqlitePrepared(this.sql);
      next.params = values.map((v) => (v === undefined ? null : v));
      return next;
    }

    private executeSync(): { results: Record<string, unknown>[]; success: boolean } {
      const stmt = sqlite.prepare(this.sql);
      const trimmed = this.sql.trim().toUpperCase();
      const returnsRows =
        trimmed.startsWith('SELECT') ||
        trimmed.startsWith('PRAGMA') ||
        /\bRETURNING\b/i.test(this.sql);

      if (returnsRows) {
        const rows = stmt.all(...(this.params as never[])) as Record<string, unknown>[];
        return { results: rows, success: true };
      }
      stmt.run(...(this.params as never[]));
      return { results: [], success: true };
    }

    async first<T = Record<string, unknown>>(): Promise<T | null> {
      const { results } = this.executeSync();
      return (results[0] as T | undefined) ?? null;
    }

    async all<T = Record<string, unknown>>(): Promise<{ results: T[] }> {
      const { results } = this.executeSync();
      return { results: results as T[] };
    }

    async run(): Promise<{ success: boolean }> {
      const { success } = this.executeSync();
      return { success };
    }

    _runInTransaction(): { results: Record<string, unknown>[]; success: boolean } {
      return this.executeSync();
    }
  }

  const db: D1DatabaseLike = {
    prepare(query: string): D1PreparedStatementLike {
      return new SqlitePrepared(query);
    },
    async batch(statements: D1PreparedStatementLike[]): Promise<unknown[]> {
      sqlite.exec('BEGIN');
      try {
        const results = statements.map((st) => (st as SqlitePrepared)._runInTransaction());
        sqlite.exec('COMMIT');
        return results;
      } catch (err) {
        sqlite.exec('ROLLBACK');
        throw err;
      }
    },
    async exec(query: string): Promise<unknown> {
      sqlite.exec(query);
      return { count: 1 };
    }
  };

  return { db, sqlite };
}
