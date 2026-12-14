import { useEffect } from 'react';
import { AppState } from 'react-native';
import { Stack } from 'expo-router';
import { color } from '@/components/screen';
import { usePlayer } from '@/stores/player';

export default function RootLayout() {
  useEffect(() => {
    const poll = () => {
      if (AppState.currentState === 'active') void usePlayer.getState().refresh();
    };
    const timer = setInterval(poll, 450);
    const subscription = AppState.addEventListener('change', state => {
      if (state !== 'active') void usePlayer.getState().refresh(true);
      else poll();
    });
    return () => {
      clearInterval(timer);
      subscription.remove();
    };
  }, []);

  return <Stack screenOptions={{ headerStyle: { backgroundColor: color.paper }, headerTintColor: color.ink, headerShadowVisible: false, headerBackTitle: '返回' }}>
    <Stack.Screen name="index" options={{ title: '翻页听' }} />
    <Stack.Screen name="player" options={{ title: '播放器' }} />
    <Stack.Screen name="probe" options={{ title: '本地能力验证' }} />
    <Stack.Screen name="settings" options={{ title: '设置' }} />
    <Stack.Screen name="reader/[id]" dangerouslySingular={(_name, params) => typeof params.id === 'string' ? params.id : undefined}
      options={{ title: '原文' }} />
  </Stack>;
}
