import type { DocumentPickerAsset } from 'expo-document-picker';
import { uuid } from 'expo';
import { Directory, File, Paths } from 'expo-file-system';
import { openAppDatabase, withAppTransaction } from '@/database';

export type DocumentKind = 'pdf' | 'markdown' | 'images';
export type Book = {
  id: string;
  title: string;
  kind: DocumentKind;
  cover_uri: string | null;
  page_count: number;
  ready_pages: number;
  last_listened: number | null;
  last_page: number | null;
};
export type SourceFile = { original_name: string; local_uri: string; mime_type: string };

const sources = new Directory(Paths.document, 'sources');
const imageExtensions = new Set(['jpg', 'jpeg', 'png', 'webp']);

function extension(name: string) {
  const dot = name.lastIndexOf('.');
  return dot < 0 ? '' : name.slice(dot + 1).toLowerCase();
}

function kindFor(name: string): DocumentKind {
  const suffix = extension(name);
  if (suffix === 'pdf') return 'pdf';
  if (suffix === 'md' || suffix === 'markdown') return 'markdown';
  if (imageExtensions.has(suffix)) return 'images';
  throw new Error(`暂不支持此格式 · ${name}`);
}

export function sourceFile(location: string): File {
  return location.startsWith('file:') ? new File(location) : new File(Paths.document, location);
}

export async function listBooks() {
  const db = await openAppDatabase();
  return db.getAllAsync<Book>(`
    SELECT d.id, d.title, d.kind,
      coalesce(d.cover_uri, CASE WHEN d.kind = 'images' THEN
        (SELECT local_uri FROM source_files WHERE document_id = d.id ORDER BY ordinal LIMIT 1)
      END) AS cover_uri, d.page_count, r.updated_at AS last_listened,
      p.page_number AS last_page,
      (SELECT COUNT(*) FROM document_pages p WHERE p.document_id = d.id
        AND p.status IN ('recognized', 'blank')) AS ready_pages
    FROM documents d
    LEFT JOIN playback_records r ON r.document_id = d.id
    LEFT JOIN document_pages p ON p.id = r.page_id
    ORDER BY r.updated_at DESC, d.created_at DESC
  `);
}

export async function getBook(id: string) {
  const db = await openAppDatabase();
  const book = await db.getFirstAsync<Pick<Book, 'id' | 'title' | 'kind' | 'page_count'>>(
    'SELECT id, title, kind, page_count FROM documents WHERE id = ?', id,
  );
  if (!book) return null;
  const files = await db.getAllAsync<SourceFile>(
    'SELECT original_name, local_uri, mime_type FROM source_files WHERE document_id = ? ORDER BY ordinal', id,
  );
  return { ...book, files };
}

export async function drainFileDeletions(protectedUris: ReadonlySet<string> = new Set(), onlyUri?: string) {
  const db = await openAppDatabase();
  const pending = onlyUri === undefined
    ? await db.getAllAsync<{ local_uri: string }>('SELECT local_uri FROM pending_file_deletions')
    : await db.getAllAsync<{ local_uri: string }>('SELECT local_uri FROM pending_file_deletions WHERE local_uri = ?', onlyUri);
  for (const { local_uri } of pending) {
    try {
      const file = sourceFile(local_uri);
      if (protectedUris.has(file.uri)) continue;
      if (file.exists) file.delete();
      await withAppTransaction(db, tx => tx.runAsync('DELETE FROM pending_file_deletions WHERE local_uri = ?', local_uri));
    } catch {
      // The queue retains failures for the next cleanup.
    }
  }
}

let recovery: Promise<void> | undefined;

export function recoverLibrary() {
  recovery ??= (async () => {
    const db = await openAppDatabase();
    await drainFileDeletions();
    if (!sources.exists) return;
    const active = new Set((await db.getAllAsync<{ id: string }>('SELECT id FROM documents')).map(row => row.id));
    for (const entry of sources.list()) {
      if (entry instanceof Directory && !active.has(entry.name)) entry.delete();
    }
  })().catch(error => {
    recovery = undefined;
    throw error;
  });
  return recovery;
}

export async function importBooks(assets: readonly DocumentPickerAsset[]) {
  await recoverLibrary();
  const classified = assets.map(asset => ({ asset, kind: kindFor(asset.name) }));
  const imageFiles = classified.filter(item => item.kind === 'images').map(item => item.asset);
  const groups = classified.filter(item => item.kind !== 'images').map(({ asset, kind }) => ({ files: [asset], kind }));
  const selections = imageFiles.length ? [...groups, { files: imageFiles, kind: 'images' as const }] : groups;
  const db = await openAppDatabase();
  const staged: Directory[] = [];
  const copies: { id: string; kind: DocumentKind; title: string; files: { name: string; uri: string; type: string; size: number }[] }[] = [];
  try {
    for (const { files, kind } of selections) {
      const id = uuid.v4();
      const dir = new Directory(sources, id);
      dir.create({ intermediates: true });
      staged.push(dir);
      const originals = [];
      for (const [index, asset] of files.entries()) {
        const fileName = `${index + 1}.${extension(asset.name)}`;
        const target = new File(dir, fileName);
        await new File(asset.uri).copy(target);
        originals.push({
          name: asset.name,
          uri: `sources/${id}/${fileName}`,
          type: asset.mimeType ?? target.type ?? '',
          size: target.size,
        });
      }
      const title = files[0]?.name.replace(/\.[^.]+$/, '') || '未命名资料';
      copies.push({ id, kind, title, files: originals });
    }

    await withAppTransaction(db, async tx => {
      const now = Date.now();
      for (const { id, kind, title, files } of copies) {
        await tx.runAsync(
          'INSERT INTO documents (id, title, kind, page_count, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)',
          id, title, kind, kind === 'pdf' ? 0 : files.length, now, now,
        );
        for (const [index, file] of files.entries()) {
          const ordinal = index + 1;
          const sourceId = `${id}:source:${ordinal}`;
          await tx.runAsync(
            'INSERT INTO source_files (id, document_id, ordinal, original_name, local_uri, mime_type, byte_size) VALUES (?, ?, ?, ?, ?, ?, ?)',
            sourceId, id, ordinal, file.name, file.uri, file.type || 'application/octet-stream', file.size,
          );
          if (kind !== 'pdf') {
            await tx.runAsync(
              'INSERT INTO document_pages (id, document_id, source_file_id, page_number, source_page_number) VALUES (?, ?, ?, ?, 1)',
              `${id}:page:${ordinal}`, id, sourceId, ordinal,
            );
          }
        }
        await tx.runAsync(
          'INSERT INTO import_tasks (id, document_id, kind, created_at, updated_at) VALUES (?, ?, ?, ?, ?)',
          `${id}:inspect`, id, 'inspect', now, now,
        );
      }
    });
  } catch (error) {
    for (const dir of staged) {
      try { if (dir.exists) dir.delete(); } catch { /* Startup recovers abandoned directories. */ }
    }
    throw error;
  }
  return copies.map(copy => copy.id);
}

export async function renameBook(id: string, title: string) {
  if (!title.trim()) throw new Error('请输入书名');
  const db = await openAppDatabase();
  await withAppTransaction(db, tx => tx.runAsync(
    'UPDATE documents SET title = ?, updated_at = ? WHERE id = ?', title.trim(), Date.now(), id,
  ));
}

export async function deleteBook(id: string, protectedUris: ReadonlySet<string>) {
  const db = await openAppDatabase();
  await withAppTransaction(db, tx => tx.runAsync('DELETE FROM documents WHERE id = ?', id));
  await drainFileDeletions(protectedUris);
}
