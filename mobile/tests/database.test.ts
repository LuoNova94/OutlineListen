import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';

import { initializeDatabase, withAppTransaction } from '../src/database/migrations.ts';
import { initialSchema } from '../src/database/schema.ts';

function openDatabase() {
  const sqlite = new DatabaseSync(':memory:', { enableForeignKeyConstraints: false });
  const db = {
    execAsync: async (sql: string) => sqlite.exec(sql),
    getFirstAsync: async <T>(sql: string) => (sqlite.prepare(sql).get() as T | undefined) ?? null,
  };
  return { sqlite, db };
}

function insertBook(sqlite: DatabaseSync, id: string) {
  sqlite.prepare(`
    INSERT INTO documents (id, title, kind, cover_uri, page_count, created_at, updated_at)
    VALUES (?, '书籍', 'pdf', ?, 1, 1, 1)
  `).run(id, `cover/${id}.jpg`);
  sqlite.prepare(`
    INSERT INTO source_files (id, document_id, ordinal, original_name, local_uri, mime_type, byte_size)
    VALUES (?, ?, 1, '书籍.pdf', ?, 'application/pdf', 1)
  `).run(`${id}-file`, id, `source/${id}.pdf`);
  sqlite.prepare(`
    INSERT INTO document_pages (id, document_id, source_file_id, page_number, source_page_number)
    VALUES (?, ?, ?, 1, 1)
  `).run(`${id}-page`, id, `${id}-file`);
}

function insertParagraph(sqlite: DatabaseSync, documentId: string, id: string) {
  sqlite.prepare(`
    INSERT INTO paragraphs (id, document_id, page_id, sort_order, original_text)
    VALUES (?, ?, ?, 1, '原始 OCR')
  `).run(id, documentId, `${documentId}-page`);
}

function cacheAudio(sqlite: DatabaseSync, id: string, paragraphId: string, textRevision = 1) {
  sqlite.prepare(`
    INSERT INTO audio_cache
      (id, paragraph_id, text_revision, synthesis_key, clip_index, local_uri, byte_size, duration_ms,
       created_at, last_used_at)
    VALUES (?, ?, ?, 'local:default', 0, ?, 50, 100, 1, 1)
  `).run(id, paragraphId, textRevision, `audio/${id}.m4a`);
}

test('initializes existing connections with foreign keys and preserves their data on rerun', async (t) => {
  const { sqlite, db } = openDatabase();
  t.after(() => sqlite.close());
  await initializeDatabase(db);
  insertBook(sqlite, 'a');
  await initializeDatabase(db);
  assert.equal(sqlite.prepare('PRAGMA user_version').get()?.user_version, 2);
  assert.equal(sqlite.prepare('PRAGMA foreign_keys').get()?.foreign_keys, 1);
  assert.equal(sqlite.prepare('SELECT id FROM documents').get()?.id, 'a');
  assert.deepEqual(sqlite.prepare('PRAGMA foreign_key_check').all(), []);

  sqlite.exec('PRAGMA user_version = 3');
  await assert.rejects(initializeDatabase(db), /newer/);
  assert.equal(sqlite.prepare('PRAGMA user_version').get()?.user_version, 3);
});

test('upgrades v1 regions with unknown origin while preserving corrections and audio', async (t) => {
  const { sqlite, db } = openDatabase();
  t.after(() => sqlite.close());
  sqlite.exec(initialSchema);
  sqlite.exec('PRAGMA user_version = 1');
  insertBook(sqlite, 'a');
  insertParagraph(sqlite, 'a', 'p1');
  sqlite.exec(`
    UPDATE paragraphs SET corrected_text = '校正后的正文' WHERE id = 'p1';
    INSERT INTO source_regions (id, paragraph_id, recognition_version, sort_order, x, y, width, height, confidence)
      VALUES ('region', 'p1', 1, 0, 0.1, 0.2, 0.5, 0.05, 1);
    UPDATE document_pages SET status = 'recognized', recognition_version = 1 WHERE id = 'a-page';
  `);
  cacheAudio(sqlite, 'cached', 'p1', 2);

  await initializeDatabase(db);
  assert.equal(sqlite.prepare('PRAGMA user_version').get()?.user_version, 2);
  const row = sqlite.prepare(`
    SELECT p.corrected_text, p.text_revision, r.origin, r.confidence, a.local_uri
    FROM paragraphs p JOIN source_regions r ON r.paragraph_id = p.id
    JOIN audio_cache a ON a.paragraph_id = p.id AND a.text_revision = p.text_revision
    WHERE r.id = 'region'
  `).get();
  assert.deepEqual({ ...row }, {
    corrected_text: '校正后的正文', text_revision: 2, origin: null, confidence: 1, local_uri: 'audio/cached.m4a',
  });
  const setOrigin = sqlite.prepare("UPDATE source_regions SET origin = ? WHERE id = 'region'");
  assert.equal(setOrigin.run('pdf').changes, 1);
  assert.equal(setOrigin.run('ocr').changes, 1);
  assert.throws(() => setOrigin.run('other'), /CHECK constraint/);
  assert.deepEqual(sqlite.prepare('PRAGMA foreign_key_check').all(), []);
});

test('does not publish a partially applied migration', async (t) => {
  const { sqlite, db } = openDatabase();
  t.after(() => sqlite.close());
  sqlite.exec('CREATE TABLE source_files (id TEXT PRIMARY KEY)');

  await assert.rejects(initializeDatabase(db), /already exists/);
  assert.equal(sqlite.prepare('PRAGMA user_version').get()?.user_version, 0);
  assert.equal(sqlite.prepare(`SELECT name FROM sqlite_master WHERE name = 'documents'`).get(), undefined);

  sqlite.exec('DROP TABLE source_files');
  await initializeDatabase(db);
  assert.equal(sqlite.prepare('PRAGMA user_version').get()?.user_version, 2);
});

test('serializes write transactions on a connection and rolls back a failed write', async (t) => {
  const { sqlite, db } = openDatabase();
  t.after(() => sqlite.close());
  await initializeDatabase(db);

  let finishFirst = () => {};
  const firstMayFinish = new Promise<void>((resolve) => { finishFirst = resolve; });
  const first = withAppTransaction(db, async () => {
    insertBook(sqlite, 'first');
    await firstMayFinish;
    throw new Error('cancel first');
  });
  const second = withAppTransaction(db, async () => insertBook(sqlite, 'second'));
  const failed = assert.rejects(first, /cancel first/);
  finishFirst();
  await Promise.all([failed, second]);
  assert.deepEqual(sqlite.prepare('SELECT id FROM documents').all().map((row) => row.id), ['second']);
});

test('requires a readable paragraph before marking a page recognized and rejects cross-book references', async (t) => {
  const { sqlite, db } = openDatabase();
  t.after(() => sqlite.close());
  await initializeDatabase(db);
  insertBook(sqlite, 'a');
  insertBook(sqlite, 'b');
  const markRecognized = sqlite.prepare(`
    UPDATE document_pages SET status = 'recognized', recognition_version = 1 WHERE id = 'a-page'
  `);

  assert.throws(() => markRecognized.run(), /recognized page requires/);
  insertParagraph(sqlite, 'a', 'p1');
  markRecognized.run();
  assert.equal(sqlite.prepare(`SELECT status FROM document_pages WHERE id = 'a-page'`).get()?.status, 'recognized');
  assert.throws(() => sqlite.exec(`
    INSERT INTO bookmarks (id, document_id, start_paragraph_id, created_at) VALUES ('favorite', 'b', 'p1', 1)
  `), /FOREIGN KEY/);
});

test('a new OCR version preserves edits and invalidates only affected audio', async (t) => {
  const { sqlite, db } = openDatabase();
  t.after(() => sqlite.close());
  await initializeDatabase(db);
  insertBook(sqlite, 'a');
  insertParagraph(sqlite, 'a', 'p1');
  insertParagraph(sqlite, 'a', 'p2');
  sqlite.exec(`UPDATE paragraphs SET corrected_text = '手动校正', manual_sort_order = 7 WHERE id = 'p1'`);
  cacheAudio(sqlite, 'edited', 'p1', 2);
  cacheAudio(sqlite, 'changed', 'p2');
  sqlite.exec(`UPDATE paragraphs SET original_text = '重识别结果', recognition_version = 2 WHERE document_id = 'a'`);

  const edited = sqlite.prepare(`SELECT * FROM paragraphs WHERE id = 'p1'`).get();
  assert.equal(edited?.corrected_text, '手动校正');
  assert.equal(edited?.manual_sort_order, 7);
  assert.equal(edited?.text_revision, 2);
  assert.deepEqual(sqlite.prepare('SELECT id FROM audio_cache').all().map((row) => row.id), ['edited']);
  assert.equal(sqlite.prepare('SELECT local_uri FROM pending_file_deletions').get()?.local_uri, 'audio/changed.m4a');
  assert.throws(() => cacheAudio(sqlite, 'stale', 'p2'), /FOREIGN KEY/);
});

test('file deletion queue survives book deletion and cache cleanup preserves its playback record', async (t) => {
  const { sqlite, db } = openDatabase();
  t.after(() => sqlite.close());
  await initializeDatabase(db);
  insertBook(sqlite, 'a');
  insertParagraph(sqlite, 'a', 'p1');
  cacheAudio(sqlite, 'clip', 'p1');
  sqlite.exec(`INSERT INTO playback_records (document_id, paragraph_id, updated_at) VALUES ('a', 'p1', 1)`);
  sqlite.exec(`INSERT INTO bookmarks (id, document_id, start_paragraph_id, created_at) VALUES ('mark', 'a', 'p1', 1)`);

  sqlite.exec('DELETE FROM audio_cache');
  assert.equal(sqlite.prepare('SELECT paragraph_id FROM playback_records').get()?.paragraph_id, 'p1');
  assert.equal(sqlite.prepare('SELECT id FROM source_files').get()?.id, 'a-file');
  assert.equal(sqlite.prepare('SELECT id FROM paragraphs').get()?.id, 'p1');
  await assert.rejects(withAppTransaction(db, async () => {
    sqlite.exec('DELETE FROM documents');
    throw new Error('cancel deletion');
  }), /cancel deletion/);
  assert.deepEqual(sqlite.prepare('SELECT local_uri FROM pending_file_deletions').all().map((row) => row.local_uri), [
    'audio/clip.m4a',
  ]);

  cacheAudio(sqlite, 'before-book-deletion', 'p1');
  sqlite.exec('DELETE FROM documents');
  assert.deepEqual(sqlite.prepare('SELECT id FROM paragraphs').all(), []);
  assert.deepEqual(sqlite.prepare('SELECT id FROM bookmarks').all(), []);
  assert.deepEqual(sqlite.prepare('SELECT document_id FROM playback_records').all(), []);
  assert.deepEqual(sqlite.prepare('SELECT local_uri FROM pending_file_deletions ORDER BY local_uri').all()
    .map((row) => row.local_uri), ['audio/before-book-deletion.m4a', 'audio/clip.m4a', 'cover/a.jpg', 'source/a.pdf']);
});

test('build 22 upgrade queues only retired Qwen clips and preserves corrections and playback', async t => {
  const { sqlite, db } = openDatabase();
  t.after(() => sqlite.close());
  await initializeDatabase(db);
  insertBook(sqlite, 'a');
  insertParagraph(sqlite, 'a', 'p1');
  sqlite.exec(`
    UPDATE paragraphs SET corrected_text = '校正后的正文' WHERE id = 'p1';
    INSERT INTO playback_records (document_id, paragraph_id, synthesis_key, position_ms, updated_at)
      VALUES ('a', 'p1', 'qwen3-tts-12hz-0.6b-customvoice-ttskit1.1.1-v1:plan', 720, 12);
    INSERT INTO audio_cache (id, paragraph_id, text_revision, synthesis_key, clip_index, local_uri,
      byte_size, duration_ms, created_at, last_used_at) VALUES
      ('f', 'p1', 2, 'qwen3-tts-12hz-0.6b-customvoice-ttskit1.1.1-v1-female', 0, 'speech-v1/f.wav', 50, 100, 1, 1),
      ('m', 'p1', 2, 'qwen3-tts-12hz-0.6b-customvoice-ttskit1.1.1-v1-male', 0, 'speech-v1/m.wav', 50, 100, 1, 1),
      ('k', 'p1', 2, 'kokoro-82m-v1.1-zh-int8', 0, 'speech-v1/k.wav', 50, 100, 1, 1),
      ('x', 'p1', 2, 'other-qwen3-tts-voice', 0, 'speech-v1/x.wav', 50, 100, 1, 1);
  `);

  await initializeDatabase(db);
  assert.deepEqual(sqlite.prepare('SELECT local_uri FROM pending_file_deletions ORDER BY local_uri').all()
    .map(row => row.local_uri), ['speech-v1/f.wav', 'speech-v1/m.wav']);
  assert.deepEqual(sqlite.prepare('SELECT id FROM audio_cache ORDER BY id').all().map(row => row.id), ['k', 'x']);
  assert.equal(sqlite.prepare('SELECT corrected_text FROM paragraphs').get()?.corrected_text, '校正后的正文');
  assert.equal(sqlite.prepare('SELECT local_uri FROM source_files').get()?.local_uri, 'source/a.pdf');
  assert.deepEqual({ ...sqlite.prepare('SELECT paragraph_id, position_ms FROM playback_records').get() },
    { paragraph_id: 'p1', position_ms: 720 });
  sqlite.exec('DELETE FROM pending_file_deletions');
  await initializeDatabase(db);
  assert.deepEqual(sqlite.prepare('SELECT local_uri FROM pending_file_deletions').all(), []);
  assert.deepEqual(sqlite.prepare('PRAGMA foreign_key_check').all(), []);
});
