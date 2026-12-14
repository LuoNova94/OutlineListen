import { initialSchema } from './schema.ts';

interface TransactionDatabase {
  execAsync(sql: string): Promise<void>;
}

interface MigrationDatabase extends TransactionDatabase {
  getFirstAsync<T>(sql: string): Promise<T | null>;
}

export const migrations = [
  { version: 1, sql: initialSchema },
  { version: 2, sql: "ALTER TABLE source_regions ADD COLUMN origin TEXT CHECK (origin IN ('pdf', 'ocr'));" },
] as const;
const schemaVersion = migrations[migrations.length - 1]?.version ?? 0;
const transactionTails = new WeakMap<TransactionDatabase, Promise<void>>();

export function withAppTransaction<Database extends TransactionDatabase, Result>(
  db: Database,
  task: (connection: Database) => Promise<Result>,
): Promise<Result> {
  const previous = transactionTails.get(db) ?? Promise.resolve();
  const current = previous.then(async () => {
    await db.execAsync('BEGIN IMMEDIATE');
    try {
      const result = await task(db);
      await db.execAsync('COMMIT');
      return result;
    } catch (error) {
      try {
        await db.execAsync('ROLLBACK');
      } catch (rollbackError) {
        throw new AggregateError([error, rollbackError], 'Could not roll back the database transaction');
      }
      throw error;
    }
  });
  transactionTails.set(db, current.then(() => undefined, () => undefined));
  return current;
}

export async function initializeDatabase(db: MigrationDatabase): Promise<void> {
  await db.execAsync('PRAGMA busy_timeout = 5000; PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON;');
  await withAppTransaction(db, async (connection) => {
    const version = (await connection.getFirstAsync<{ user_version: number }>('PRAGMA user_version'))?.user_version ?? 0;
    if (version > schemaVersion) {
      throw new Error(`Database version ${version} is newer than supported version ${schemaVersion}`);
    }

    for (const migration of migrations) {
      if (migration.version > version) {
        await connection.execAsync(migration.sql);
        await connection.execAsync(`PRAGMA user_version = ${migration.version}`);
      }
    }

    // Build 22 used the same schema. Queue its retired voice files once,
    // before any player can own them, without scanning every book on each launch.
    if (version === 2 && !await connection.getFirstAsync("SELECT 1 FROM settings WHERE key = 'cleanup:qwen3-tts-22'")) {
      await connection.execAsync(`
        DELETE FROM audio_cache WHERE synthesis_key GLOB 'qwen3-tts-*';
        INSERT INTO settings (key, value) VALUES ('cleanup:qwen3-tts-22', 'true');
      `);
    }
  });
}
