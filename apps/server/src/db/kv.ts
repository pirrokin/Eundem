import type { DatabaseSync } from 'node:sqlite';

/** Petit magasin clé/valeur JSON (réglages, état persistant du Salon, sorties connues…). */
export function kvGet<T>(db: DatabaseSync, key: string): T | undefined {
  const row = db.prepare('SELECT value FROM kv WHERE key = ?').get(key) as { value: string } | undefined;
  if (!row) return undefined;
  try {
    return JSON.parse(row.value) as T;
  } catch {
    return undefined;
  }
}

export function kvSet(db: DatabaseSync, key: string, value: unknown): void {
  db.prepare(
    `INSERT INTO kv (key, value, updated_at) VALUES (?, ?, ?)
     ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`,
  ).run(key, JSON.stringify(value), Date.now());
}

export function kvDelete(db: DatabaseSync, key: string): void {
  db.prepare('DELETE FROM kv WHERE key = ?').run(key);
}
