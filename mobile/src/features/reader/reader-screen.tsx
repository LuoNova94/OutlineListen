import { useCallback, useEffect, useRef, useState } from 'react';
import { Alert, Keyboard, Pressable, ScrollView, StyleSheet, Text, TextInput, View } from 'react-native';
import { router, Stack, useLocalSearchParams } from 'expo-router';
import { Action, Icon, IconButton, Panel, color, styles } from '@/components/screen';
import { deleteBook, getBook, renameBook, sourceFile } from '@/repositories/library';
import { bookStartChoices, chapterScope, type PlaybackSelection } from '@/repositories/playback';
import { playWholeBook, requestBookSwitch } from '@/features/player/play-book';
import {
  cancelQueuedRecognition, correctParagraph, getBookmarks, getChapters, getPage, getRecognitionProgress, getRegion,
  inspectPdf, moveParagraph, pauseRecognition, queueRecognition, recognizePage, recoverRecognition,
  runQueuedRecognition, toggleBookmark,
} from '@/repositories/reader';
import { usePlayer } from '@/stores/player';
import { outlineNative } from '../../../modules/outline-native';
import { PlaybackSheet } from '@/features/player/playback-options';
import { ReaderToolbar } from './reader-toolbar';
import { PageImage } from './page-image';
import { PdfDocumentView } from './pdf-document-view';
import { ReaderPlaybackControls } from './reader-playback-controls';

type Book = NonNullable<Awaited<ReturnType<typeof getBook>>>;
type BookmarkRows = Awaited<ReturnType<typeof getBookmarks>>;

function messageOf(cause: unknown): string {
  return cause instanceof Error ? cause.message : String(cause);
}

export default function ReaderScreen() {
  const { id, page, paragraph } = useLocalSearchParams<{ id: string; page?: string; paragraph?: string }>();
  const requested = Number(page);
  const initialPage = Number.isSafeInteger(requested) && requested >= 1 ? requested : 1;
  return <Reader key={`${id}:${initialPage}:${paragraph ?? ''}`} id={id} initialPage={initialPage} initialParagraph={paragraph} />;
}

function Reader({ id, initialPage, initialParagraph }: { id: string; initialPage: number; initialParagraph?: string }) {
  const [book, setBook] = useState<Book | null>();
  const [page, setPage] = useState(initialPage);
  const pageRef = useRef(initialPage);
  const mounted = useRef(true);
  const refreshGeneration = useRef(0);
  const refreshingRecognition = useRef(false);
  const [chosenTab, setTab] = useState<'text' | 'source'>();
  const tab = chosenTab ?? (book?.kind === 'pdf' ? 'source' : 'text');
  const [content, setContent] = useState<Awaited<ReturnType<typeof getPage>>>();
  const [chapters, setChapters] = useState<Awaited<ReturnType<typeof getChapters>>>([]);
  const [progress, setProgress] = useState<Awaited<ReturnType<typeof getRecognitionProgress>>>();
  const [bookmarks, setBookmarks] = useState<BookmarkRows>();
  const [showContents, setShowContents] = useState(false);
  const [showTasks, setShowTasks] = useState(false);
  const [showManage, setShowManage] = useState(false);
  const [title, setTitle] = useState('');
  const [selectedChapter, setSelectedChapter] = useState<string>();
  const [focusedParagraph, setFocusedParagraph] = useState(initialParagraph);
  const [expanded, setExpanded] = useState<string>();
  const [allowedStart, setAllowedStart] = useState<string>();
  const [editing, setEditing] = useState<{ id: string; text: string }>();
  const [rangeStart, setRangeStart] = useState<string>();
  const [region, setRegion] = useState<Awaited<ReturnType<typeof getRegion>>>();
  const [spokenRegion, setSpokenRegion] = useState<{ id: string; value: Awaited<ReturnType<typeof getRegion>> }>();
  const [raw, setRaw] = useState<string>();
  const [fitPdfContent, setFitPdfContent] = useState(true);
  const [pdfScrollRequest, setPdfScrollRequest] = useState<{ page: number; sequence: number }>();
  const [sourceError, setSourceError] = useState('');
  const [sourceRetry, setSourceRetry] = useState(0);
  const [loadingBook, setLoadingBook] = useState(true);
  const [busy, setBusy] = useState(false);
  const [recognizingCurrent, setRecognizingCurrent] = useState(false);
  const [priorityPage, setPriorityPage] = useState<number>();
  const [startingBatch, setStartingBatch] = useState(false);
  const [error, setError] = useState('');
  const preparingThisBook = usePlayer(state => state.busy && state.selection?.documentId === id);
  const cannotReplace = usePlayer(state => !!state.switchingVoice && state.selection?.documentId === id);
  const activeParagraph = usePlayer(state => {
    const { prepared, status } = state;
    if (!prepared || prepared.selection.documentId !== id || status?.state === 'completed' || status?.state === 'error') return;
    const clip = prepared.clips[status?.index ?? 0];
    return prepared.paragraphs.find(row => row.id === clip?.paragraphId && row.pageNumber === page)?.id;
  });
  const highlightId = activeParagraph ?? focusedParagraph;
  useEffect(() => {
    if (!book || !expanded) return;
    const controller = new AbortController();
    void bookStartChoices(book, page, controller.signal).then(rows => {
      if (!controller.signal.aborted && rows.some(row => row.id === expanded)) setAllowedStart(expanded);
    }).catch(() => { /* Other paragraph actions remain available without a book starting point. */ });
    return () => { controller.abort(); setAllowedStart(undefined); };
  }, [expanded, book, page]);
  useEffect(() => {
    if (!highlightId || tab !== 'source' || book?.kind !== 'pdf') return;
    let current = true;
    void getRegion(highlightId).then(value => {
      if (current) setSpokenRegion({ id: highlightId, value });
    }).catch(() => { if (current) setSpokenRegion(undefined); });
    return () => { current = false; };
  }, [highlightId, tab, book?.kind]);
  const highlight = region ?? (spokenRegion?.id === highlightId ? spokenRegion?.value : undefined);

  const refresh = useCallback(async () => {
    const target = pageRef.current;
    const generation = ++refreshGeneration.current;
    const [result, outline, taskProgress] = await Promise.all([getPage(id, target), getChapters(id), getRecognitionProgress(id)]);
    if (!mounted.current || generation !== refreshGeneration.current) return;
    if (target === pageRef.current) setContent(result);
    setChapters(outline);
    setProgress(taskProgress);
  }, [id]);

  const load = useCallback(async () => {
    setLoadingBook(true);
    setError('');
    try {
      const result = await getBook(id);
      if (!mounted.current) return;
      setBook(result);
      if (!result) return;
      setTitle(result.title);
      await recoverRecognition(id);
      let availablePages = result.page_count;
      if (result.kind === 'pdf' && !availablePages) {
        availablePages = await inspectPdf(id);
        if (mounted.current) setBook({ ...result, page_count: availablePages });
      }
      if (availablePages && pageRef.current > availablePages) {
        pageRef.current = 1;
        if (mounted.current) {
          setPage(1);
          setFocusedParagraph(undefined);
        }
      }
      if (result.kind === 'markdown') {
        const markdownPage = await getPage(id, 1);
        if (markdownPage?.status === 'pending' && mounted.current) await recognizePage(id, result.kind, markdownPage);
      }
    } catch (cause) {
      if (mounted.current) setError(messageOf(cause));
    } finally {
      if (mounted.current) {
        setLoadingBook(false);
        await refresh().catch(cause => setError(messageOf(cause)));
      }
    }
  }, [id, refresh]);

  useEffect(() => {
    mounted.current = true;
    void load();
    return () => { mounted.current = false; };
  }, [load]);

  const batchState = progress?.batch ?? 'idle';
  const recognizing = (progress?.running ?? 0) > 0;
  useEffect(() => {
    const active = batchState !== 'idle' || recognizing || startingBatch || recognizingCurrent || preparingThisBook;
    if (!active) {
      if (refreshingRecognition.current) {
        refreshingRecognition.current = false;
        void refresh().catch(cause => { if (mounted.current) setError(messageOf(cause)); });
      }
      return;
    }
    refreshingRecognition.current = true;
    let refreshing = false;
    const timer = setInterval(() => {
      if (refreshing) return;
      refreshing = true;
      void refresh().catch(cause => setError(messageOf(cause))).finally(() => { refreshing = false; });
    }, 600);
    return () => clearInterval(timer);
  }, [batchState, recognizing, startingBatch, recognizingCurrent, preparingThisBook, refresh]);

  const sourceLocation = book?.kind === 'markdown' ? book.files[0]?.local_uri : undefined;
  const pageCount = book?.page_count ?? 0;
  const viewingPdf = book?.kind === 'pdf' && tab === 'source';
  useEffect(() => {
    if (tab !== 'source' || !sourceLocation) return;
    let current = true;
    setSourceError('');
    const showSource = async () => {
      const text = await sourceFile(sourceLocation).text();
      if (current) setRaw(text);
    };
    void showSource().catch(cause => { if (current) setSourceError(messageOf(cause)); });
    return () => { current = false; };
  }, [sourceLocation, sourceRetry, tab]);

  function chooseTab(next: 'text' | 'source') {
    if (next !== tab) {
      setPdfScrollRequest(undefined);
      setExpanded(undefined);
      if (next === 'text') setRegion(undefined);
    }
    setTab(next);
    if (viewingPdf && next === 'text') void refresh().catch(cause => setError(messageOf(cause)));
  }

  async function update(operation: () => Promise<void>) {
    setBusy(true);
    setError('');
    try { await operation(); }
    catch (cause) { if (mounted.current) setError(messageOf(cause)); }
    finally { if (mounted.current) setBusy(false); }
  }

  async function openPlayer(scope: PlaybackSelection['scope']) {
    if (!book || !await requestBookSwitch(book)) return;
    setExpanded(undefined);
    usePlayer.getState().select({ documentId: id, title: book.title, scope });
    router.push('/player');
  }

  async function startHere(paragraphId: string) {
    if (!book || cannotReplace || !await requestBookSwitch(book)) return;
    setExpanded(undefined);
    setFocusedParagraph(undefined);
    setSelectedChapter(undefined);
    setRegion(undefined);
    void playWholeBook(book, { openPlayer: false, prepareOnly: book.kind === 'pdf',
      startAt: { kind: 'book', startPage: page, startParagraphId: paragraphId } });
  }

  function askDelete() {
    Alert.alert('删除资料？', `将删除翻页听保存的「${book?.title}」副本和收听记录。`, [
      { text: '取消', style: 'cancel' },
      { text: '删除', style: 'destructive', onPress: () => void update(async () => {
        const player = usePlayer.getState();
        if (player.busy) throw new Error('音频正在准备，请稍后再删除。');
        if (player.prepared?.selection.documentId === id) {
          await outlineNative.stop();
          player.clearPrepared();
        }
        await cancelQueuedRecognition(id);
        await deleteBook(id, new Set(usePlayer.getState().prepared?.clips.map(clip => clip.uri) ?? []));
        router.back();
      }) },
    ]);
  }

  const showPage = useCallback((target: number, options: { chapter?: string; paragraph?: string }, refreshNow: boolean) => {
    if (target !== pageRef.current) setContent(undefined);
    pageRef.current = target;
    setPage(target);
    setSourceError('');
    setRegion(undefined);
    setEditing(undefined);
    setExpanded(undefined);
    setSelectedChapter(options.chapter);
    setFocusedParagraph(options.paragraph);
    setBookmarks(undefined);
    if (refreshNow) void refresh().catch(cause => setError(messageOf(cause)));
  }, [refresh]);

  const onVisiblePdfPage = useCallback((visiblePage: number) => {
    if (visiblePage !== pageRef.current) showPage(visiblePage, {}, false);
  }, [showPage]);

  function goTo(target: number, options: { chapter?: string; paragraph?: string } = {}) {
    if (!Number.isInteger(target) || target < 1 || target > pageCount) return;
    Keyboard.dismiss();
    if (viewingPdf) setPdfScrollRequest(previous => ({ page: target, sequence: (previous?.sequence ?? 0) + 1 }));
    showPage(target, options, !viewingPdf);
  }

  async function startBatch(range?: { start: number; end: number }) {
    if (!book || startingBatch) return;
    setStartingBatch(true);
    setError('');
    setShowTasks(true);
    try {
      if (range) await queueRecognition(id, range.start, range.end);
      await runQueuedRecognition(id, book.kind);
    } catch (cause) {
      if (mounted.current) setError(messageOf(cause));
    } finally {
      if (mounted.current) {
        setStartingBatch(false);
        await refresh().catch(cause => setError(messageOf(cause)));
      }
    }
  }

  function recognizeCurrent(replace = false) {
    if (!book || !content) return;
    if (batchState === 'running' && !replace) {
      void update(async () => {
        await queueRecognition(id, content.page_number, content.page_number, 1);
        setPriorityPage(content.page_number);
        await refresh();
      });
      return;
    }
    setRecognizingCurrent(true);
    void update(async () => {
      try { await recognizePage(id, book.kind, content, replace); }
      finally {
        if (mounted.current) setRecognizingCurrent(false);
        await refresh();
      }
    });
  }

  const currentReady = content?.status === 'recognized';
  const currentBlank = content?.status === 'blank';
  const original = book?.kind === 'images' && content ? sourceFile(content.local_uri).uri : undefined;
  const chapter = chapters.find(item => item.id === selectedChapter);
  let paragraphs = content?.paragraphs ?? [];
  if (focusedParagraph) paragraphs = paragraphs.filter(paragraph => paragraph.id === focusedParagraph);
  else if (chapter && book?.kind === 'markdown') {
    const ids = new Set([chapter.id]);
    for (const item of chapters) if (item.parentId && ids.has(item.parentId)) ids.add(item.id);
    paragraphs = paragraphs.filter(paragraph => paragraph.chapterId && ids.has(paragraph.chapterId));
  }
  const isBatchBusy = startingBatch || batchState !== 'idle';
  const totalReady = progress?.ready ?? 0;
  const totalFailed = progress?.failed ?? 0;
  const queued = progress?.queued ?? 0;
  const toolbar = book && <ReaderToolbar kind={book.kind} tab={tab} page={page} pageCount={pageCount}
    fit={fitPdfContent} toggleFit={() => setFitPdfContent(value => !value)} chooseTab={chooseTab}
    goTo={goTo} contentsOpen={showContents} toggleContents={chapters.length ? () => {
      Keyboard.dismiss();
      setShowManage(false);
      setShowContents(true);
    } : undefined} />;

  const contents = showContents && chapters.length > 0 && <PlaybackSheet title="目录" compact close={() => setShowContents(false)}>
    <View style={pdfUi.chapterList}>
      {chapters.map(item => <Pressable key={item.id} accessibilityRole="button" accessibilityState={{ selected: selectedChapter === item.id }}
        style={({ pressed }) => [pdfUi.chapter, { paddingLeft: 16 + 12 * Math.min(5, Math.max(0, item.depth - 1)) },
          (pressed || selectedChapter === item.id) && pdfUi.highlight]}
        onPress={() => {
          goTo(item.page, { chapter: item.id });
          setShowContents(false);
          if (!viewingPdf) chooseTab('text');
        }}>
        <Text style={[styles.body, pdfUi.grow]}>{item.title}</Text>
        {book?.kind !== 'markdown' && <Text style={styles.detail}>{item.page}</Text>}
      </Pressable>)}
    </View>
  </PlaybackSheet>;

  const management = book && showManage && <PlaybackSheet title="管理资料" compact close={() => setShowManage(false)}>
    <TextInput value={title} onChangeText={setTitle} accessibilityLabel="书名" style={styles.input} />
    <View style={styles.row}>
      <Action label="保存书名" disabled={busy || !title.trim() || title.trim() === book.title} onPress={() => void update(async () => {
        await renameBook(id, title);
        setBook({ ...book, title: title.trim() });
        setShowManage(false);
      })} />
      <Action label="删除资料" disabled={busy || isBatchBusy || recognizing} onPress={askDelete} />
    </View>
    {error ? <Text style={pdfUi.message}>{error}</Text> : null}
  </PlaybackSheet>;
  const controls = book && <ReaderPlaybackControls book={book} page={page} onStartPage={start => {
    if (!mounted.current) return;
    setRegion(undefined);
    setFocusedParagraph(undefined);
    setBookmarks(undefined);
    if (pageRef.current !== start) goTo(start);
  }} />;
  const header = {
    title: book?.title ?? '原文',
    headerRight: book ? () => <IconButton label={showManage ? '收起资料管理' : '管理资料'} icon="ellipsis-horizontal" onPress={() => {
      setShowContents(false);
      setShowManage(value => !value);
    }} /> : undefined,
  };

  if (book?.kind === 'pdf' && viewingPdf) {
    return <View style={styles.screen}>
      <Stack.Screen options={header} />
      {toolbar}
      {contents}
      {management}
      {error ? <Text selectable accessibilityLiveRegion="polite" style={[styles.detail, pdfUi.message]}>{error}</Text> : null}
      {pageCount > 0 ? <PdfDocumentView documentId={id} pageCount={pageCount} initialPage={page <= pageCount ? page : 1}
        scrollRequest={pdfScrollRequest} onVisiblePage={onVisiblePdfPage} fitContent={fitPdfContent}
        highlight={highlight ? { page, region: highlight } : undefined} />
        : <View style={pdfUi.empty}>
          <Text style={styles.body}>{loadingBook ? '正在打开 PDF…' : '未能读取 PDF 页数。'}</Text>
          {!loadingBook && <Action label="重试打开 PDF" onPress={() => void load()} />}
        </View>}
      {controls}
    </View>;
  }

  const readerContent = <ScrollView key={page} style={pdfUi.paper} keyboardShouldPersistTaps="handled"
    keyboardDismissMode="on-drag" automaticallyAdjustKeyboardInsets contentContainerStyle={pdfUi.article}>
    {error ? <Text selectable accessibilityLiveRegion="polite" style={styles.body}>{error}</Text> : null}
    {book === undefined ? <Text style={styles.detail}>{loadingBook ? '正在打开资料…' : '无法打开这份资料。'}</Text> : null}
    {book === null ? <Text style={styles.detail}>资料已删除或无法打开。</Text> : null}
    {!book && !loadingBook && error ? <Action label="重试打开" onPress={() => void load()} /> : null}
    {book && <>
      {book.kind === 'pdf' && !pageCount && <Panel>
        <Text style={styles.body}>{loadingBook ? '正在读取页数和目录…' : '未能读取 PDF 页数。'}</Text>
        {!loadingBook && <Action label="重试读取 PDF" onPress={() => void load()} />}
      </Panel>}
      {tab === 'source' && <Panel>
        <Text selectable style={styles.detail}>{content?.original_name ?? book.files[0]?.original_name}</Text>
        {sourceError ? <>
          <Text accessibilityLiveRegion="polite" style={styles.body}>{sourceError}</Text>
          <Action label="重试打开原件" onPress={() => setSourceRetry(attempt => attempt + 1)} />
        </> : book.kind === 'markdown' ? (
          <Text selectable style={styles.body}>{raw === undefined ? '正在读取 Markdown…' : raw || '这份原件没有文字。'}</Text>
        ) : original ? <PageImage key={original} uri={original} region={region} /> : (
          <Text style={styles.detail}>{loadingBook || content ? '正在打开原件…' : '等待页面信息。'}</Text>
        )}
      </Panel>}
      {tab === 'text' && book.kind !== 'markdown' && pageCount > 0 && !content && <Panel>
        <Text style={styles.detail}>{content === undefined ? '正在打开本页…' : '此页还没有可识别的页面记录。'}</Text>
      </Panel>}
      {tab === 'text' && (content || book.kind === 'markdown') && <View style={pdfUi.articleBody}>
        {chapter && <View style={styles.row}>
          <Text accessibilityRole="header" style={styles.heading}>{chapter.title}</Text>
          {book.kind === 'markdown' && <Action label="显示全文" onPress={() => setSelectedChapter(undefined)} />}
        </View>}
        {content?.last_error ? <Text style={styles.body}>{content.last_error}</Text> : null}
        {currentBlank ? <Text style={styles.detail}>此页没有文字。</Text> : null}
        {!content && book.kind === 'markdown' && loadingBook ? <Text style={styles.detail}>正在解析 Markdown…</Text> : null}
        {content && !currentReady && !currentBlank && <Text style={styles.detail}>
          {content.status === 'processing' || recognizingCurrent ? '正在识别…' : batchState === 'running' && priorityPage === page
            ? '本页已排在队列前方。' : content.status === 'failed' ? '此页识别失败，可重试。' : '此页等待识别。'}
        </Text>}
        {content && <View style={pdfUi.tools}>
          {currentReady ? <Pressable accessibilityRole="button" style={pdfUi.link} onPress={() => openPlayer({ kind: 'page', pageId: content.id })}>
            <Icon name="headset-outline" size={18} /><Text style={styles.actionText}>{book.kind === 'markdown' ? '听全文' : '听本页'}</Text>
          </Pressable>
            : !currentBlank && <Action label={batchState === 'running' ? '优先识别本页' : content.status === 'failed'
              ? '重试识别' : book.kind === 'markdown' ? '解析 Markdown' : '识别本页'} filled
              disabled={busy || (isBatchBusy && batchState !== 'running') || content.status === 'processing'} onPress={() => recognizeCurrent()} />}
          {chapter && currentReady && <Action label="听本章" disabled={busy} onPress={() => void update(async () => openPlayer(await chapterScope(id, chapter.id)))} />}
          <View style={pdfUi.grow} />
          <Pressable accessibilityRole="button" style={pdfUi.link} disabled={busy} onPress={() => {
            if (bookmarks) setBookmarks(undefined);
            else void update(async () => setBookmarks(await getBookmarks(id)));
          }}>
            <Icon name={bookmarks ? 'reader-outline' : 'bookmark-outline'} size={17} />
            <Text style={styles.actionText}>{bookmarks ? '正文' : '收藏'}</Text>
          </Pressable>
          {(book.kind !== 'markdown' || currentReady || currentBlank) && <Pressable accessibilityRole="button" accessibilityLabel="识别选项"
            style={pdfUi.link} accessibilityState={{ expanded: showTasks }} onPress={() => setShowTasks(!showTasks)}>
            <Icon name="scan-outline" size={17} />
            <Text style={styles.actionText}>识别</Text>
            <Icon name={showTasks ? 'chevron-up' : 'chevron-down'} size={13} />
          </Pressable>}
        </View>}
        {content && (showTasks || isBatchBusy || queued > 0) && <View style={pdfUi.tasks}>
          {book.kind !== 'markdown' && <Text style={styles.detail}>已识别 {totalReady} / {pageCount} 页{totalFailed > 0 ? `，${totalFailed} 页待重试` : ''}</Text>}
          {(isBatchBusy || queued > 0) && <Text accessibilityLiveRegion="polite" style={styles.detail}>
            {batchState === 'cancelling' ? '正在取消批量识别。' : batchState === 'pausing' ? '本页完成后暂停。' : isBatchBusy ? '正在逐页识别。' : ''}
            {queued > 0 ? `待识别 ${queued} 页。` : ''}
          </Text>}
          <View style={styles.row}>
            {batchState === 'running' && <Action label="暂停" onPress={() => {
              pauseRecognition(id);
              void refresh().catch(cause => setError(messageOf(cause)));
            }} />}
            {(queued > 0 || batchState !== 'idle') && <Action label="取消批量" disabled={busy || batchState === 'cancelling'} onPress={() => void update(async () => {
              await cancelQueuedRecognition(id);
              await refresh();
            })} />}
            {queued > 0 && !isBatchBusy && <Action label="继续识别" filled onPress={() => void startBatch()} />}
            {!isBatchBusy && queued === 0 && chapter && book.kind === 'pdf' && <Action label="识别本章" disabled={busy} onPress={() => void update(async () => {
              const scope = await chapterScope(id, chapter.id);
              if (scope.kind === 'chapter' && scope.pageRange) void startBatch(scope.pageRange);
            })} />}
            {!isBatchBusy && queued === 0 && book.kind !== 'markdown' && totalReady < pageCount && <Action
              label={totalFailed > 0 && totalReady + totalFailed === pageCount ? '重试失败页面' : '识别剩余页面'}
              disabled={busy} onPress={() => void startBatch({ start: 1, end: pageCount })} />}
            {(currentReady || currentBlank) && <Action label="重新识别本页" disabled={busy || isBatchBusy} onPress={() => recognizeCurrent(true)} />}
          </View>
        </View>}
        {content?.warnings.map((warning, index) => <Text key={index} selectable style={styles.detail}>{warning}</Text>)}
        {bookmarks ? bookmarks.length === 0 ? <Text style={styles.detail}>还没有收藏的段落。</Text> : bookmarks.map(mark => <View key={mark.id} style={{ gap: 4 }}>
          <Text numberOfLines={3} style={styles.body}>{mark.text}</Text>
          <Action label={book.kind === 'markdown' ? '查看段落' : `查看第 ${mark.page} 页段落`} onPress={() => goTo(mark.page, { paragraph: mark.id })} />
        </View>) : <>
          {focusedParagraph && <Action label="显示该页全文" onPress={() => setFocusedParagraph(undefined)} />}
          {rangeStart && <View style={styles.row}>
            <Text style={styles.detail}>已选择 A 点，请选择结束段。</Text>
            <Action label="清除 A 点" onPress={() => setRangeStart(undefined)} />
          </View>}
          {paragraphs.map((paragraph, index) => <View key={paragraph.id}>
            {editing?.id === paragraph.id ? <>
              <TextInput multiline accessibilityLabel="校正文字" value={editing.text} onChangeText={text => setEditing({ id: paragraph.id, text })} style={styles.input} />
              <View style={styles.row}>
                <Action label="保存校正" disabled={busy || !editing.text.trim()} filled onPress={() => void update(async () => {
                  await correctParagraph(paragraph.id, editing.text);
                  setEditing(undefined);
                  await refresh();
                })} />
                <Action label="取消" onPress={() => setEditing(undefined)} />
              </View>
            </> : <>
              <Pressable accessibilityRole="button" accessibilityHint="打开段落操作" accessibilityState={{ selected: activeParagraph === paragraph.id }}
                onPress={() => setExpanded(paragraph.id)}
                style={({ pressed }) => [pdfUi.paragraph, (pressed || activeParagraph === paragraph.id) && pdfUi.highlight]}>
                <View style={pdfUi.grow}>
                  <Text style={paragraph.kind === 'heading' ? pdfUi.heading : pdfUi.line}>{paragraph.text}</Text>
                  {paragraph.requires_review === 1 ? <Text style={styles.detail}>待核对</Text> : null}
                </View>
                <Icon name={paragraph.bookmarked ? 'bookmark' : 'ellipsis-horizontal'} size={17}
                  tint={paragraph.bookmarked ? color.green : '#809188'} />
              </Pressable>
              {expanded === paragraph.id && <PlaybackSheet compact title="段落操作" close={() => setExpanded(undefined)}>
                <Text selectable style={styles.body}>{paragraph.text}</Text>
                {allowedStart === paragraph.id && <Action label="从这里读到书末" icon="headset-outline"
                  filled disabled={cannotReplace} onPress={() => startHere(paragraph.id)} />}
                <View style={styles.row}>
                  {paragraph.kind !== 'other' && <Action label="只听本段" onPress={() => {
                    void openPlayer({ kind: 'paragraph', paragraphId: paragraph.id });
                  }} />}
                  {rangeStart ? <Action label="设为 B 点并收听" onPress={() => {
                    void openPlayer({ kind: 'custom', startParagraphId: rangeStart, endParagraphId: paragraph.id });
                  }} /> : null}
                <Action label="校正" disabled={busy} onPress={() => { setExpanded(undefined); setEditing({ id: paragraph.id, text: paragraph.text }); }} />
                <Action label={paragraph.bookmarked ? '取消收藏' : '收藏此段'} disabled={busy} onPress={() => void update(async () => {
                  await toggleBookmark(id, paragraph.id);
                  setExpanded(undefined);
                  await refresh();
                })} />
                <Action label={rangeStart === paragraph.id ? 'A 点已选' : '设为 A 点'} filled={rangeStart === paragraph.id} onPress={() => { setRangeStart(paragraph.id); setExpanded(undefined); }} />
                {paragraph.hasRegion === 1 && <Action label="定位原图" disabled={busy} onPress={() => void update(async () => {
                  const selectedPage = pageRef.current;
                  const selectedRegion = await getRegion(paragraph.id);
                  if (selectedPage === pageRef.current && mounted.current) {
                    setRegion(selectedRegion);
                    chooseTab('source');
                  }
                })} />}
                {content && !focusedParagraph && <>
                  <Action label="上移" disabled={busy || index === 0} onPress={() => void update(async () => {
                    await moveParagraph(content.id, paragraph.id, -1);
                    await refresh();
                  })} />
                  <Action label="下移" disabled={busy || index === paragraphs.length - 1} onPress={() => void update(async () => {
                    await moveParagraph(content.id, paragraph.id, 1);
                    await refresh();
                  })} />
                </>}
                </View>
                {error ? <Text style={pdfUi.message}>{error}</Text> : null}
              </PlaybackSheet>}
            </>}
          </View>)}
        </>}
      </View>}
    </>}
  </ScrollView>;

  return <View style={styles.screen}>
    <Stack.Screen options={header} />
    {toolbar}
    {contents}
    {management}
    {readerContent}
    {controls}
  </View>;
}

const pdfUi = StyleSheet.create({
  paper: { flex: 1, backgroundColor: color.white },
  grow: { flex: 1 },
  article: { paddingHorizontal: 16, paddingBottom: 44, paddingTop: 6, gap: 10 },
  articleBody: { gap: 8 },
  tools: { flexDirection: 'row', alignItems: 'center', flexWrap: 'wrap', gap: 18, paddingHorizontal: 6, marginBottom: 8,
    paddingBottom: 4, borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: color.line },
  link: { flexDirection: 'row', alignItems: 'center', minHeight: 44, gap: 5 },
  tasks: { padding: 12, borderRadius: 16, backgroundColor: color.paper, gap: 8 },
  chapterList: { backgroundColor: color.white, borderRadius: 18, overflow: 'hidden' },
  chapter: { flexDirection: 'row', alignItems: 'center', paddingVertical: 14, paddingRight: 16, gap: 14,
    borderBottomWidth: StyleSheet.hairlineWidth, borderColor: color.line },
  paragraph: { flexDirection: 'row', alignItems: 'center', gap: 8, paddingVertical: 10, paddingHorizontal: 9, minHeight: 48, borderRadius: 12 },
  highlight: { backgroundColor: color.mint },
  line: { fontSize: 18, lineHeight: 31, color: color.ink },
  heading: { fontSize: 22, lineHeight: 33, color: color.green, fontWeight: '700' },
  message: { paddingHorizontal: 12, paddingBottom: 4, color: color.danger },
  empty: { flex: 1, alignItems: 'center', justifyContent: 'center', gap: 10, padding: 16 },
});
