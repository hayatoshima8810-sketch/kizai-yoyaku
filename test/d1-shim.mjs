// テスト用：Node内蔵のSQLiteでCloudflare D1の使い方（prepare/bind/all/first/run/batch）を再現する
import { DatabaseSync } from "node:sqlite";

export function fakeD1() {
  const db = new DatabaseSync(":memory:");
  const returnsRows = (sql) => /^\s*(select|with)\b/i.test(sql) || /\breturning\b/i.test(sql);
  class Stmt {
    constructor(sql, args = []) {
      this.sql = sql;
      this.args = args;
    }
    bind(...a) {
      return new Stmt(this.sql, a);
    }
    _run() {
      const st = db.prepare(this.sql);
      const rows = returnsRows(this.sql) ? st.all(...this.args) : (st.run(...this.args), []);
      return { results: rows.map((r) => ({ ...r })), success: true, meta: {} };
    }
    async all() {
      return this._run();
    }
    async first(col) {
      const r = this._run().results[0];
      return r ? (col ? r[col] : r) : null;
    }
    async run() {
      return this._run();
    }
  }
  return {
    prepare: (sql) => new Stmt(sql),
    async batch(stmts) {
      db.exec("BEGIN");
      try {
        const out = stmts.map((s) => s._run());
        db.exec("COMMIT");
        return out;
      } catch (e) {
        db.exec("ROLLBACK");
        throw e;
      }
    },
  };
}
