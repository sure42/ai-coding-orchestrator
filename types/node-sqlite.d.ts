// Minimal typings for Node's built-in node:sqlite (Node 22+).
// @types/node@20 does not ship them yet.
declare module "node:sqlite" {
  export class StatementSync {
    run(...params: unknown[]): { changes: number; lastInsertRowid: number | bigint };
    get(...params: unknown[]): unknown;
    all(...params: unknown[]): unknown[];
  }

  export class DatabaseSync {
    constructor(path: string, options?: Record<string, unknown>);
    prepare(sql: string): StatementSync;
    exec(sql: string): void;
    close(): void;
  }
}
