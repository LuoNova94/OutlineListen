import type { AppleVoiceChoices } from '@/services/tts/apple';
import { openAppDatabase, withAppTransaction } from '@/database';

export async function getSetting<T>(key: string, fallback: T): Promise<T> {
  const db = await openAppDatabase();
  const record = await db.getFirstAsync<{ value: string }>('SELECT value FROM settings WHERE key = ?', key);
  return record ? JSON.parse(record.value) as T : fallback;
}

export async function setSetting(key: string, value: unknown) {
  const db = await openAppDatabase();
  await withAppTransaction(db, tx => tx.runAsync(
    'INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value',
    key, JSON.stringify(value),
  ));
}

const appleVoiceKey = 'apple-voice-choices';

export function getAppleVoiceChoices() {
  return getSetting<AppleVoiceChoices>(appleVoiceKey, {});
}

export function saveAppleVoiceChoices(choices: AppleVoiceChoices) {
  return setSetting(appleVoiceKey, choices);
}
