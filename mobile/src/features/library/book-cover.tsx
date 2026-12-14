import { Image, StyleSheet, Text, View } from 'react-native';
import type { DocumentKind } from '@/repositories/library';

const formats = { pdf: 'PDF', markdown: 'MD', images: '图片' } as const;

// Each jacket is printed in two inks on tinted paper.
const jackets = [
  { paper: '#DFEBD6', ink: '#225449', tint: '#98BD95' },
  { paper: '#F6E3C7', ink: '#974D33', tint: '#E8AE71' },
  { paper: '#DDE8F2', ink: '#3A5578', tint: '#8EAFCD' },
  { paper: '#F1E7CB', ink: '#6C5A32', tint: '#CDB45E' },
  { paper: '#DFEAE9', ink: '#236263', tint: '#83B6AF' },
] as const;

function jacketFor(kind: DocumentKind, title?: string) {
  if (!title) return jackets[kind === 'pdf' ? 0 : kind === 'images' ? 1 : 2];
  let key = 0;
  for (const letter of title) key = (key * 31 + letter.charCodeAt(0)) >>> 0;
  return jackets[key % jackets.length]!;
}

export function BookCover({ kind, title, uri, width = 54 }: {
  kind: DocumentKind; title?: string; uri?: string; width?: number;
}) {
  const { paper, ink, tint } = jacketFor(kind, title);
  return <View accessibilityElementsHidden importantForAccessibility="no-hide-descendants"
    style={[ui.book, { width, height: Math.round(width * 1.35) }]}>
    <View style={[ui.jacket, { backgroundColor: paper }]}>
      {uri ? <Image style={StyleSheet.absoluteFill} source={{ uri }} resizeMode="cover" /> : <>
        <Text allowFontScaling={false} style={[ui.format, { fontSize: width * 0.16, color: ink }]}>{formats[kind]}</Text>
        <View style={[ui.hill, { backgroundColor: tint, right: '-55%', bottom: '-54%' }]} />
        <View style={[ui.hill, { backgroundColor: ink, left: '-65%', bottom: '-64%' }]} />
        <View style={[ui.sun, { backgroundColor: ink }]} />
      </>}
      <View style={ui.spine} />
    </View>
  </View>;
}

const ui = StyleSheet.create({
  book: {
    flexShrink: 0, borderRadius: 5, backgroundColor: '#FFFEF7', paddingBottom: 2,
    boxShadow: '0 1px 1px #182F2828, 0 3px 6px #182F2812',
  },
  jacket: { flex: 1, borderRadius: 4, borderTopRightRadius: 7, borderBottomRightRadius: 7, overflow: 'hidden' },
  format: { position: 'absolute', top: '10%', left: '21%', fontWeight: '800', letterSpacing: 0.6 },
  hill: { position: 'absolute', width: '145%', aspectRatio: 1, borderRadius: 100 },
  sun: { position: 'absolute', right: '19%', top: '27%', width: '16%', aspectRatio: 1, borderRadius: 100 },
  spine: {
    position: 'absolute', top: 0, bottom: 0, left: 0, width: '11%',
    backgroundColor: '#132E2512', borderRightWidth: 1, borderRightColor: '#FFFFFF80',
  },
});
