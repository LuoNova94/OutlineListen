export const initialSchema = /* sql */ `
CREATE TABLE documents (
  id TEXT PRIMARY KEY,
  title TEXT NOT NULL CHECK (length(trim(title)) > 0),
  kind TEXT NOT NULL CHECK (kind IN ('pdf', 'markdown', 'images')),
  cover_uri TEXT,
  page_count INTEGER NOT NULL DEFAULT 0 CHECK (page_count >= 0),
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
) STRICT;

CREATE TABLE source_files (
  id TEXT PRIMARY KEY,
  document_id TEXT NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
  ordinal INTEGER NOT NULL CHECK (ordinal >= 1),
  original_name TEXT NOT NULL,
  local_uri TEXT NOT NULL UNIQUE,
  mime_type TEXT NOT NULL,
  byte_size INTEGER NOT NULL CHECK (byte_size >= 0),
  UNIQUE (document_id, ordinal),
  UNIQUE (document_id, id)
) STRICT;

CREATE TABLE document_pages (
  id TEXT PRIMARY KEY,
  document_id TEXT NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
  source_file_id TEXT NOT NULL,
  page_number INTEGER NOT NULL CHECK (page_number >= 1),
  source_page_number INTEGER NOT NULL CHECK (source_page_number >= 1),
  status TEXT NOT NULL DEFAULT 'pending'
    CHECK (status IN ('pending', 'processing', 'recognized', 'blank', 'failed')),
  recognition_version INTEGER NOT NULL DEFAULT 0 CHECK (recognition_version >= 0),
  recognizer TEXT,
  last_error TEXT,
  FOREIGN KEY (document_id, source_file_id) REFERENCES source_files(document_id, id),
  UNIQUE (document_id, page_number),
  UNIQUE (source_file_id, source_page_number),
  UNIQUE (document_id, id),
  CHECK (status NOT IN ('recognized', 'blank') OR recognition_version > 0)
) STRICT;

CREATE TABLE chapters (
  id TEXT PRIMARY KEY,
  document_id TEXT NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
  parent_id TEXT,
  page_id TEXT,
  title TEXT NOT NULL,
  depth INTEGER NOT NULL CHECK (depth >= 1),
  sort_order INTEGER NOT NULL CHECK (sort_order >= 0),
  FOREIGN KEY (document_id, parent_id) REFERENCES chapters(document_id, id) DEFERRABLE INITIALLY DEFERRED,
  FOREIGN KEY (document_id, page_id) REFERENCES document_pages(document_id, id) DEFERRABLE INITIALLY DEFERRED,
  UNIQUE (document_id, id),
  CHECK (parent_id IS NULL OR parent_id <> id)
) STRICT;

CREATE TABLE paragraphs (
  id TEXT PRIMARY KEY,
  document_id TEXT NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
  page_id TEXT NOT NULL,
  chapter_id TEXT,
  kind TEXT NOT NULL DEFAULT 'paragraph'
    CHECK (kind IN ('heading', 'paragraph', 'list_item', 'table_row', 'quote', 'code', 'other')),
  sort_order INTEGER NOT NULL CHECK (sort_order >= 0),
  manual_sort_order INTEGER CHECK (manual_sort_order >= 0),
  original_text TEXT NOT NULL CHECK (length(trim(original_text, char(9) || char(10) || char(13) || ' ')) > 0),
  corrected_text TEXT CHECK (length(trim(corrected_text, char(9) || char(10) || char(13) || ' ')) > 0),
  recognition_version INTEGER NOT NULL DEFAULT 1 CHECK (recognition_version >= 1),
  text_revision INTEGER NOT NULL DEFAULT 1 CHECK (text_revision >= 1),
  requires_review INTEGER NOT NULL DEFAULT 0 CHECK (requires_review IN (0, 1)),
  is_active INTEGER NOT NULL DEFAULT 1 CHECK (is_active IN (0, 1)),
  FOREIGN KEY (document_id, page_id) REFERENCES document_pages(document_id, id) DEFERRABLE INITIALLY DEFERRED,
  FOREIGN KEY (document_id, chapter_id) REFERENCES chapters(document_id, id) DEFERRABLE INITIALLY DEFERRED,
  UNIQUE (document_id, id),
  UNIQUE (id, text_revision)
) STRICT;

CREATE TABLE source_regions (
  id TEXT PRIMARY KEY,
  paragraph_id TEXT NOT NULL REFERENCES paragraphs(id) ON DELETE CASCADE,
  recognition_version INTEGER NOT NULL CHECK (recognition_version >= 1),
  sort_order INTEGER NOT NULL CHECK (sort_order >= 0),
  x REAL NOT NULL CHECK (x >= 0),
  y REAL NOT NULL CHECK (y >= 0),
  width REAL NOT NULL CHECK (width > 0),
  height REAL NOT NULL CHECK (height > 0),
  confidence REAL CHECK (confidence BETWEEN 0 AND 1),
  CHECK (x + width <= 1 AND y + height <= 1),
  UNIQUE (paragraph_id, recognition_version, sort_order)
) STRICT;

CREATE TABLE import_tasks (
  id TEXT PRIMARY KEY,
  document_id TEXT NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
  page_id TEXT,
  kind TEXT NOT NULL CHECK (kind IN ('inspect', 'recognize_page')),
  status TEXT NOT NULL DEFAULT 'queued'
    CHECK (status IN ('queued', 'running', 'completed', 'failed', 'cancelled')),
  priority INTEGER NOT NULL DEFAULT 0,
  attempt_count INTEGER NOT NULL DEFAULT 0 CHECK (attempt_count >= 0),
  run_token TEXT,
  lease_expires_at INTEGER,
  checkpoint TEXT,
  last_error TEXT,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  FOREIGN KEY (document_id, page_id) REFERENCES document_pages(document_id, id) DEFERRABLE INITIALLY DEFERRED,
  CHECK ((kind = 'recognize_page') = (page_id IS NOT NULL)),
  CHECK ((status = 'running') = (run_token IS NOT NULL)),
  CHECK ((run_token IS NULL) = (lease_expires_at IS NULL))
) STRICT;

CREATE TABLE audio_cache (
  id TEXT PRIMARY KEY,
  paragraph_id TEXT NOT NULL,
  text_revision INTEGER NOT NULL,
  synthesis_key TEXT NOT NULL,
  clip_index INTEGER NOT NULL CHECK (clip_index >= 0),
  clip_count INTEGER NOT NULL DEFAULT 1 CHECK (clip_count > clip_index),
  local_uri TEXT NOT NULL UNIQUE,
  byte_size INTEGER NOT NULL CHECK (byte_size > 0),
  duration_ms INTEGER NOT NULL CHECK (duration_ms > 0),
  created_at INTEGER NOT NULL,
  last_used_at INTEGER NOT NULL,
  FOREIGN KEY (paragraph_id, text_revision) REFERENCES paragraphs(id, text_revision) ON DELETE CASCADE,
  UNIQUE (paragraph_id, text_revision, synthesis_key, clip_index)
) STRICT;

CREATE TABLE playback_records (
  document_id TEXT PRIMARY KEY REFERENCES documents(id) ON DELETE CASCADE,
  chapter_id TEXT,
  page_id TEXT,
  paragraph_id TEXT,
  text_revision INTEGER CHECK (text_revision >= 1),
  synthesis_key TEXT,
  clip_index INTEGER CHECK (clip_index >= 0),
  position_ms INTEGER NOT NULL DEFAULT 0 CHECK (position_ms >= 0),
  speed REAL NOT NULL DEFAULT 1 CHECK (speed > 0),
  scope_kind TEXT NOT NULL DEFAULT 'book' CHECK (scope_kind IN ('book', 'chapter', 'page', 'paragraph', 'custom')),
  scope_chapter_id TEXT,
  scope_page_id TEXT,
  start_paragraph_id TEXT,
  end_paragraph_id TEXT,
  repeat_total INTEGER DEFAULT 1 CHECK (repeat_total >= 1),
  repeat_current INTEGER NOT NULL DEFAULT 1 CHECK (repeat_current >= 1 AND repeat_current <= coalesce(repeat_total, repeat_current)),
  recitation_enabled INTEGER NOT NULL DEFAULT 0 CHECK (recitation_enabled IN (0, 1)),
  pause_ms INTEGER NOT NULL DEFAULT 0 CHECK (pause_ms >= 0),
  remaining_pause_ms INTEGER NOT NULL DEFAULT 0 CHECK (remaining_pause_ms BETWEEN 0 AND pause_ms),
  phase TEXT NOT NULL DEFAULT 'audio' CHECK (phase IN ('audio', 'waiting', 'buffering', 'completed')),
  updated_at INTEGER NOT NULL,
  FOREIGN KEY (document_id, chapter_id) REFERENCES chapters(document_id, id) DEFERRABLE INITIALLY DEFERRED,
  FOREIGN KEY (document_id, page_id) REFERENCES document_pages(document_id, id) DEFERRABLE INITIALLY DEFERRED,
  FOREIGN KEY (document_id, paragraph_id) REFERENCES paragraphs(document_id, id) DEFERRABLE INITIALLY DEFERRED,
  FOREIGN KEY (document_id, scope_chapter_id) REFERENCES chapters(document_id, id) DEFERRABLE INITIALLY DEFERRED,
  FOREIGN KEY (document_id, scope_page_id) REFERENCES document_pages(document_id, id) DEFERRABLE INITIALLY DEFERRED,
  FOREIGN KEY (document_id, start_paragraph_id) REFERENCES paragraphs(document_id, id) DEFERRABLE INITIALLY DEFERRED,
  FOREIGN KEY (document_id, end_paragraph_id) REFERENCES paragraphs(document_id, id) DEFERRABLE INITIALLY DEFERRED,
  CHECK ((scope_kind = 'chapter') = (scope_chapter_id IS NOT NULL)),
  CHECK ((scope_kind = 'page') = (scope_page_id IS NOT NULL)),
  CHECK ((scope_kind IN ('paragraph', 'custom')) = (start_paragraph_id IS NOT NULL)),
  CHECK ((scope_kind = 'custom') = (end_paragraph_id IS NOT NULL)),
  CHECK (phase = 'waiting' OR remaining_pause_ms = 0)
) STRICT;

CREATE TABLE bookmarks (
  id TEXT PRIMARY KEY,
  document_id TEXT NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
  start_paragraph_id TEXT NOT NULL,
  end_paragraph_id TEXT,
  label TEXT,
  created_at INTEGER NOT NULL,
  FOREIGN KEY (document_id, start_paragraph_id) REFERENCES paragraphs(document_id, id) DEFERRABLE INITIALLY DEFERRED,
  FOREIGN KEY (document_id, end_paragraph_id) REFERENCES paragraphs(document_id, id) DEFERRABLE INITIALLY DEFERRED
) STRICT;

CREATE TABLE settings (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL
) STRICT;

CREATE TABLE pending_file_deletions (
  local_uri TEXT PRIMARY KEY,
  queued_at INTEGER NOT NULL DEFAULT (CAST(strftime('%s', 'now') AS INTEGER) * 1000)
) STRICT;

CREATE INDEX document_pages_status ON document_pages(document_id, status, page_number);
CREATE INDEX chapters_document_order ON chapters(document_id, sort_order, id);
CREATE INDEX paragraphs_page_order ON paragraphs(document_id, page_id, coalesce(manual_sort_order, sort_order), id);
CREATE INDEX paragraphs_chapter ON paragraphs(document_id, chapter_id);
CREATE UNIQUE INDEX import_tasks_inspect ON import_tasks(document_id) WHERE kind = 'inspect';
CREATE UNIQUE INDEX import_tasks_page ON import_tasks(page_id) WHERE kind = 'recognize_page';
CREATE INDEX import_tasks_document ON import_tasks(document_id, page_id);
CREATE INDEX import_tasks_queue ON import_tasks(status, priority DESC, created_at, id);
CREATE INDEX audio_cache_last_used ON audio_cache(last_used_at);
CREATE INDEX playback_records_recent ON playback_records(updated_at DESC);
CREATE INDEX bookmarks_document ON bookmarks(document_id, created_at);

CREATE TRIGGER document_pages_insert_recognized
BEFORE INSERT ON document_pages
WHEN NEW.status = 'recognized'
BEGIN
  SELECT RAISE(ABORT, 'recognized page requires persisted paragraphs');
END;

CREATE TRIGGER document_pages_mark_recognized
BEFORE UPDATE OF status ON document_pages
WHEN NEW.status = 'recognized' AND NOT EXISTS (
  SELECT 1 FROM paragraphs WHERE document_id = NEW.document_id AND page_id = NEW.id AND is_active = 1
)
BEGIN
  SELECT RAISE(ABORT, 'recognized page requires persisted paragraphs');
END;

CREATE TRIGGER paragraphs_invalidate_audio
AFTER UPDATE OF original_text, corrected_text ON paragraphs
WHEN coalesce(NEW.corrected_text, NEW.original_text) <> coalesce(OLD.corrected_text, OLD.original_text)
BEGIN
  DELETE FROM audio_cache WHERE paragraph_id = NEW.id;
  UPDATE paragraphs SET text_revision = OLD.text_revision + 1 WHERE id = NEW.id;
END;

CREATE TRIGGER source_files_queue_deletion
AFTER DELETE ON source_files
BEGIN
  INSERT INTO pending_file_deletions (local_uri) VALUES (OLD.local_uri) ON CONFLICT DO NOTHING;
END;

CREATE TRIGGER documents_queue_cover_deletion
AFTER DELETE ON documents
WHEN OLD.cover_uri IS NOT NULL
BEGIN
  INSERT INTO pending_file_deletions (local_uri) VALUES (OLD.cover_uri) ON CONFLICT DO NOTHING;
END;

CREATE TRIGGER documents_queue_replaced_cover
AFTER UPDATE OF cover_uri ON documents
WHEN OLD.cover_uri IS NOT NULL AND OLD.cover_uri IS NOT NEW.cover_uri
BEGIN
  INSERT INTO pending_file_deletions (local_uri) VALUES (OLD.cover_uri) ON CONFLICT DO NOTHING;
END;

CREATE TRIGGER audio_cache_queue_deletion
AFTER DELETE ON audio_cache
BEGIN
  INSERT INTO pending_file_deletions (local_uri) VALUES (OLD.local_uri) ON CONFLICT DO NOTHING;
END;
`;
