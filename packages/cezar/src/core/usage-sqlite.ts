import { defaultRunProviderCommand } from './provider-auth.ts';

/** Prefer the optional system CLI; newer Node hosts can read SQLite without a dependency. */
export async function readUsageSqlite(path: string, sql: string): Promise<unknown[]> {
  const result = await defaultRunProviderCommand('sqlite3', ['-readonly', '-json', path, sql], 5_000);
  if (result.exitCode === 0) return JSON.parse(result.stdout || '[]') as unknown[];
  if (result.errorCode !== 'ENOENT') throw new Error('Usage database could not be read');
  const moduleName = 'node:sqlite';
  const { DatabaseSync } = await import(moduleName);
  const database = new DatabaseSync(path, { readOnly: true });
  try { return database.prepare(sql).all() as unknown[]; }
  finally { database.close(); }
}
