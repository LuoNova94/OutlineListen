import { useState } from 'react';
import { Image, Text, View } from 'react-native';
import { styles } from '@/components/screen';
import type { TextRegion } from '../../../modules/outline-native';

export function PageImage({ uri, region, label = '原件图像' }: {
  uri: string;
  region?: Pick<TextRegion, 'x' | 'y' | 'width' | 'height'> | null;
  label?: string;
}) {
  const [ratio, setRatio] = useState<number>();
  const [failed, setFailed] = useState(false);
  if (failed) return <Text style={styles.detail}>无法打开这张原图。</Text>;
  return <View style={{ width: '100%', aspectRatio: ratio ?? 1 }}>
    <Image accessibilityLabel={label} source={{ uri }} resizeMode="contain" style={{ width: '100%', height: '100%' }}
      onLoad={({ nativeEvent: { source } }) => { if (source.width > 0 && source.height > 0) setRatio(source.width / source.height); }}
      onError={() => setFailed(true)} />
    {region && ratio !== undefined && <View pointerEvents="none" style={{
      position: 'absolute', left: `${region.x * 100}%`, top: `${region.y * 100}%`,
      width: `${region.width * 100}%`, height: `${region.height * 100}%`,
      borderWidth: 2, borderColor: '#98651A', backgroundColor: '#F4BF4233',
    }} />}
  </View>;
}
