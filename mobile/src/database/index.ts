import { openDatabaseAsync, type SQLiteDatabase } from 'expo-sqlite';

import { initializeDatabase, withAppTransaction } from './migrations.ts';

export { initializeDatabase, migrations, withAppTransaction } from './migrations.ts';

let database: Promise<SQLiteDatabase> | undefined;

export function openAppDatabase(): Promise<SQLiteDatabase> {
  database ??= openDatabaseAsync('outline-listen.db', { useNewConnection: true }).then(async (db) => {
    try {
      await initializeDatabase(db);
      await withAppTransaction(db, async tx => {
        await tx.runAsync(`
          UPDATE document_pages SET status = 'pending'
          WHERE status = 'processing' AND id IN (SELECT page_id FROM import_tasks WHERE status = 'running')
        `);
        await tx.runAsync(`
          UPDATE import_tasks SET status = 'queued', run_token = NULL, lease_expires_at = NULL, updated_at = ?
          WHERE status = 'running'
        `, Date.now());
      });
      return db;
    } catch (error) {
      await db.closeAsync();
      throw error;
    }
  }).catch((error: unknown) => {
    database = undefined;
    throw error;
  });
  return database;
}
