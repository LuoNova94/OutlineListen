import { useEffect, useState } from 'react';
import { Text, View } from 'react-native';
import * as DocumentPicker from 'expo-document-picker';
import { outlineNative, type PlaybackStatus, type TextRegion, type Voice } from '../../../modules/outline-native';
import { Action, Panel, Screen, styles } from '@/components/screen';
import { usePlayer } from '@/stores/player';
import { prepareProbe, restoreProbe, type PreparedProbe } from './probe-audio';

const stateLabels: Record<PlaybackStatus['state'], string> = {
  idle: '空闲', preparing: '准备中', playing: '朗读中', paused: '已暂停', waiting: '播放中',
  buffering: '等待音频', completed: '已完成', error: '播放异常',
};

type ProbeSection = 'preparation' | 'playback' | 'ocr';

export default function ProbeScreen() {
  const [voices, setVoices] = useState<Voice[]>([]);
  const [voiceId, setVoiceId] = useState('');
  const [rate, setRate] = useState(1);
  const [rounds, setRounds] = useState(2);
  const [prepared, setPrepared] = useState<PreparedProbe>();
  const [status, setStatus] = useState<PlaybackStatus>();
  const [regions, setRegions] = useState<TextRegion[]>();
  const [pending, setPending] = useState<ProbeSection>();
  const [feedback, setFeedback] = useState<{ section: ProbeSection; message: string }>();
  const busy = pending !== undefined;

  useEffect(() => {
    let active = true;
    outlineNative.capabilities().then(({ voices }) => {
      const chinese = voices.filter(voice => voice.language.toLowerCase().startsWith('zh') && voice.offline !== false);
      if (active) {
        setVoices(chinese);
        setVoiceId(chinese[0]?.id ?? '');
        if (!chinese.length) setFeedback({ section: 'preparation', message: '未找到可选的中文系统音色。请安装中文语音后重试。' });
      }
    }).catch(error => { if (active) setFeedback({ section: 'preparation', message: String(error) }); });
    const refresh = () => {
      outlineNative.playbackStatus().then(result => { if (active) setStatus(result); })
        .catch(error => { if (active) setFeedback({ section: 'playback', message: String(error) }); });
    };
    refresh();
    const timer = setInterval(refresh, 350);
    return () => { active = false; clearInterval(timer); };
  }, []);

  async function run(section: ProbeSection, operation: () => Promise<void>) {
    setPending(section);
    setFeedback(undefined);
    try {
      await operation();
    } catch (error) {
      setFeedback({ section, message: error instanceof Error ? error.message : String(error) });
    } finally {
      setPending(undefined);
    }
  }

  function playSamples() {
    void run('preparation', async () => {
      const result = await prepareProbe({ voiceId, rate, rounds }, false);
      usePlayer.getState().clearPrepared();
      setPrepared(result);
      await outlineNative.play();
      setFeedback({ section: 'preparation', message: '已开始播放全部样例。' });
    });
  }

  function restore() {
    void run('playback', async () => {
      const result = await restoreProbe();
      setVoiceId(result.plan.voiceId);
      setRate(result.plan.rate);
      setRounds(result.plan.rounds);
      usePlayer.getState().clearPrepared();
      setPrepared(result);
      setFeedback({ section: 'playback', message: '已恢复上次样例设置。点「播放」继续。' });
    });
  }

  function recognize() {
    void run('ocr', async () => {
      const result = await DocumentPicker.getDocumentAsync({ type: 'image/*' });
      const image = result.canceled ? undefined : result.assets[0];
      if (image) setRegions(await outlineNative.recognizeImage(image.uri));
    });
  }

  function messageFor(section: ProbeSection) {
    const message = pending === section
      ? section === 'preparation' ? '正在准备音频，请稍候…' : '正在处理…'
      : feedback?.section === section ? feedback.message : undefined;
    return message ? <Text selectable accessibilityLiveRegion="polite" style={styles.detail}>{message}</Text> : null;
  }

  const current = status && prepared?.clips[status.index];
  const canPlay = prepared !== undefined || (status !== undefined && status.state !== 'idle');
  const displayState = stateLabels[status?.state ?? 'idle'];

  return <Screen>
    <Panel>
      <Text style={styles.heading}>中文文件合成</Text>
      <Text style={styles.detail}>使用系统音色合成两段样例。第一段包含两个语音片段。</Text>
      <View style={styles.row}>
        {voices.map(voice => <Action key={voice.id} label={voice.name} filled={voiceId === voice.id} disabled={busy} onPress={() => setVoiceId(voice.id)} />)}
      </View>
      <Text style={styles.detail}>倍速</Text>
      <View style={styles.row}>
        {[0.75, 1, 1.25, 1.5, 1.75, 2].map(value => <Action key={value} label={`${value}×`} filled={rate === value} disabled={busy} onPress={() => setRate(value)} />)}
      </View>
      <Text style={styles.detail}>循环轮数</Text>
      <View style={styles.row}>
        {[1, 2, 3, 5].map(value => <Action key={value} label={String(value)} filled={rounds === value} disabled={busy} onPress={() => setRounds(value)} />)}
      </View>
      <View style={styles.row}>
        <Action label={pending === 'preparation' ? '正在准备…' : '播放全部样例'} filled disabled={!voiceId || busy} onPress={playSamples} />
      </View>
      {messageFor('preparation')}
    </Panel>
    <Panel>
      <Text style={styles.heading}>播放与断点</Text>
      <Text accessibilityLiveRegion="polite" style={styles.body}>{displayState}</Text>
      {current && status && <Text style={styles.detail}>第 {current.round} 轮 · {current.paragraphId === 'p1' ? '第 1 段' : '第 2 段'} · {(status.positionMs / 1000).toFixed(1)} 秒</Text>}
      <View style={styles.row}>
        <Action label="播放" filled disabled={!canPlay || busy} onPress={() => void run('playback', () => outlineNative.play())} />
        <Action label="暂停" disabled={!canPlay || busy} onPress={() => void run('playback', () => outlineNative.pause())} />
        <Action label="停止" disabled={!canPlay || busy} onPress={() => void run('playback', () => outlineNative.stop())} />
        <Action label="恢复上次断点" disabled={busy} onPress={restore} />
      </View>
      {messageFor('playback')}
    </Panel>
    <Panel>
      <Text style={styles.heading}>本地 OCR</Text>
      <Action label="选择图片识别" disabled={busy} onPress={recognize} />
      {regions && <Text selectable style={styles.body}>{regions.length ? regions.map(region => region.text).join('\n') : '未识别到文字。'}</Text>}
      {messageFor('ocr')}
    </Panel>
  </Screen>;
}
