import { type ComponentRef, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import {
  Image, type NativeScrollEvent, type NativeSyntheticEvent, ScrollView, StyleSheet, Text, View,
} from 'react-native';
import { Action, color, styles } from '@/components/screen';
import { getPdfPreview } from '@/repositories/reader';
import { readPdfPageFraming, type PdfPageFraming } from '@/services/pdf/page-framing';
import {
  createPdfScrollLayout, fitPdfImageWidth, pageAtOffset, pdfPageGap, pdfScrollAnchor, pdfScrollOffset, pdfScrollWindow,
} from './pdf-scroll-layout';

type Region = { x: number; y: number; width: number; height: number };
type ScrollRequest = { page: number; sequence: number };
type ScrollMetrics = { layout: ReturnType<typeof createPdfScrollLayout>; height: number };

function PdfPage({ documentId, page, height, framing, fitContent, highlight, onFraming }: {
  documentId: string;
  page: number;
  height: number;
  framing?: PdfPageFraming;
  fitContent: boolean;
  highlight?: Region;
  onFraming(page: number, frame: PdfPageFraming): void;
}) {
  const [preview, setPreview] = useState<{ uri?: string; error?: string }>({});
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    let current = true;
    void getPdfPreview(documentId, page).then(async uri => {
      if (!current) return;
      const next = await readPdfPageFraming(uri).catch(() => null);
      if (!current) return;
      if (next) onFraming(page, next);
      setPreview({ uri });
    }).catch(cause => {
      if (current) setPreview({ error: cause instanceof Error ? cause.message : String(cause) });
    });
    return () => { current = false; };
  }, [documentId, page, attempt, onFraming]);

  const geometry = framing ? fitPdfImageWidth(framing, fitContent) : undefined;

  return <View style={[ui.page, { height }]}>
    {preview.uri ? <View style={[ui.pageImage, {
      width: `${(geometry?.imageWidth ?? 1) * 100}%`,
      left: `${(geometry?.imageLeft ?? 0) * 100}%`,
      height: `${(geometry?.imageHeight ?? 1) * 100}%`,
      top: `${(geometry?.imageTop ?? 0) * 100}%`,
    }]}>
      <Image accessibilityLabel={`PDF 第 ${page} 页`} resizeMode="contain" resizeMethod="resize"
        source={{ uri: preview.uri }} style={StyleSheet.absoluteFill}
        onLoad={({ nativeEvent: { source } }) => {
          if (!framing && source.width > 0 && source.height > 0) {
            onFraming(page, { width: source.width, height: source.height, left: 0, right: 0, top: 0, bottom: 0 });
          }
        }}
        onError={() => setPreview({ error: `无法打开 PDF 第 ${page} 页。` })} />
      {highlight && <View pointerEvents="none" style={[ui.highlight, {
        left: `${highlight.x * 100}%`, top: `${highlight.y * 100}%`,
        width: `${highlight.width * 100}%`, height: `${highlight.height * 100}%`,
      }]} />}
    </View> : <View style={ui.placeholder}>
      <Text style={styles.detail}>{preview.error ?? `第 ${page} 页`}</Text>
      {preview.error && <Action label="重试" onPress={() => {
        setPreview({});
        setAttempt(value => value + 1);
      }} />}
    </View>}
  </View>;
}

export function PdfDocumentView({ documentId, pageCount, initialPage, scrollRequest, onVisiblePage, fitContent = true, highlight }: {
  documentId: string;
  pageCount: number;
  initialPage: number;
  scrollRequest?: ScrollRequest;
  onVisiblePage(page: number): void;
  fitContent?: boolean;
  highlight?: { page: number; region: Region };
}) {
  const scrollView = useRef<ComponentRef<typeof ScrollView>>(null);
  const visiblePageChanged = useRef(onVisiblePage);
  const metrics = useRef<ScrollMetrics | undefined>(undefined);
  const offset = useRef(0);
  const lastVisible = useRef<number | undefined>(undefined);
  const appliedSequence = useRef<number | undefined>(undefined);
  const pendingScroll = useRef<number | undefined>(undefined);
  const frame = useRef<number | undefined>(undefined);
  const [viewport, setViewport] = useState({ width: 0, height: 0 });
  const [frames, setFrames] = useState<ReadonlyMap<number, PdfPageFraming>>(() => new Map());
  const [range, setRange] = useState(() => ({ first: initialPage, last: initialPage }));
  const pageWidth = viewport.width;
  const layout = useMemo(() => {
    const ratios = new Map<number, number>();
    for (const [page, framing] of frames) ratios.set(page, fitPdfImageWidth(framing, fitContent).aspectRatio);
    return createPdfScrollLayout(pageCount, pageWidth, ratios);
  }, [pageCount, pageWidth, frames, fitContent]);

  useLayoutEffect(() => { visiblePageChanged.current = onVisiblePage; }, [onVisiblePage]);

  const updateWindow = useCallback((scroll: number, current: ScrollMetrics) => {
    const nextRange = pdfScrollWindow(current.layout, scroll, current.height);
    setRange(previous => previous.first === nextRange.first && previous.last === nextRange.last ? previous : nextRange);
  }, []);

  const acceptScroll = useCallback((scroll: number, current: ScrollMetrics) => {
    offset.current = scroll;
    updateWindow(scroll, current);
    const nextPage = pageAtOffset(current.layout, scroll + 0.5);
    if (lastVisible.current !== nextPage) {
      lastVisible.current = nextPage;
      visiblePageChanged.current(nextPage);
    }
  }, [updateWindow]);

  const applyPendingScroll = useCallback(() => {
    if (pendingScroll.current === undefined || frame.current !== undefined) return;
    frame.current = requestAnimationFrame(() => {
      frame.current = undefined;
      if (pendingScroll.current !== undefined) {
        scrollView.current?.scrollTo({ y: pendingScroll.current, animated: false });
      }
    });
  }, []);

  const requestPage = scrollRequest?.page;
  const requestSequence = scrollRequest?.sequence;
  useLayoutEffect(() => {
    if (!pageWidth || !viewport.height || !pageCount) return;
    const previous = metrics.current;
    const current = { layout, height: viewport.height };
    const hasRequest = requestPage !== undefined && requestSequence !== appliedSequence.current;
    const anchor = hasRequest
      ? { page: requestPage, fraction: 0 }
      : previous
        ? pdfScrollAnchor(previous.layout, pendingScroll.current ?? offset.current)
        : { page: initialPage, fraction: 0 };
    appliedSequence.current = requestSequence;
    metrics.current = current;
    const destination = pdfScrollOffset(layout, anchor);

    if (Math.abs(destination - offset.current) < 0.5 && pendingScroll.current === undefined) {
      acceptScroll(destination, current);
    } else {
      pendingScroll.current = destination;
      updateWindow(destination, current);
      applyPendingScroll();
    }
  }, [acceptScroll, applyPendingScroll, initialPage, layout, pageCount, pageWidth, requestPage, requestSequence, updateWindow, viewport.height]);

  useEffect(() => () => { if (frame.current !== undefined) cancelAnimationFrame(frame.current); }, []);

  const observeScroll = useCallback((event: NativeSyntheticEvent<NativeScrollEvent>) => {
    if (!metrics.current) return;
    let y = Math.max(0, event.nativeEvent.contentOffset.y);
    if (pendingScroll.current !== undefined) {
      if (Math.abs(y - pendingScroll.current) > 1) return;
      y = pendingScroll.current;
      pendingScroll.current = undefined;
    }
    acceptScroll(y, metrics.current);
  }, [acceptScroll]);

  const beginDrag = useCallback((event: NativeSyntheticEvent<NativeScrollEvent>) => {
    pendingScroll.current = undefined;
    observeScroll(event);
  }, [observeScroll]);

  const rememberFraming = useCallback((page: number, next: PdfPageFraming) => {
    setFrames(previous => {
      const existing = previous.get(page);
      return existing?.width === next.width && existing.height === next.height && existing.left === next.left && existing.right === next.right
        && existing.top === next.top && existing.bottom === next.bottom
        ? previous : new Map(previous).set(page, next);
    });
  }, []);

  const first = Math.min(pageCount, range.first);
  const last = Math.min(pageCount, range.last);
  const finalPageHeight = layout.heights[pageCount - 1] ?? 0;
  const padding = Math.max(0, viewport.height - finalPageHeight - pdfPageGap);
  const pages = pageWidth && first > 0
    ? Array.from({ length: last - first + 1 }, (_, index) => first + index)
    : [];

  return <ScrollView ref={scrollView} accessibilityLabel="PDF 原件页" style={ui.scroller}
    contentInsetAdjustmentBehavior="never" keyboardShouldPersistTaps="handled"
    onLayout={({ nativeEvent }) => {
      const { width, height } = nativeEvent.layout;
      setViewport(previous => previous.width === width && previous.height === height ? previous : { width, height });
    }}
    onScroll={observeScroll} onScrollBeginDrag={beginDrag} scrollEventThrottle={16}
    onContentSizeChange={applyPendingScroll}
  >
    {pages.length > 0 && <>
      <View style={{ height: layout.offsets[first - 1] }} />
      {pages.map(page => <PdfPage key={`${documentId}:${page}`} documentId={documentId}
        page={page} height={layout.heights[page - 1]!} framing={frames.get(page)} fitContent={fitContent}
        highlight={highlight?.page === page ? highlight.region : undefined} onFraming={rememberFraming} />)}
      <View style={{ height: layout.totalHeight - (layout.offsets[last - 1]! + layout.heights[last - 1]! + pdfPageGap) + padding }} />
    </>}
  </ScrollView>;
}

const ui = StyleSheet.create({
  scroller: { flex: 1, backgroundColor: color.paper },
  page: { width: '100%', marginBottom: pdfPageGap, backgroundColor: color.white, overflow: 'hidden' },
  pageImage: { position: 'absolute' },
  placeholder: { flex: 1, alignItems: 'center', justifyContent: 'center', gap: 10, padding: 12 },
  highlight: { position: 'absolute', borderBottomWidth: 1.5, borderColor: '#679451', borderRadius: 3, backgroundColor: '#B9DC683F' },
});
