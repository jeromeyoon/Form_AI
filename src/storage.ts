import AsyncStorage from '@react-native-async-storage/async-storage';

import type { ScanRecord, UserProfile } from './types';

const PROFILE_KEY = 'formcheck.profile';
const HISTORY_KEY = 'formcheck.history';

async function safeGet<T>(key: string, fallback: T): Promise<T> {
  try {
    const raw = await AsyncStorage.getItem(key);
    if (!raw) return fallback;
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

async function safeSet<T>(key: string, value: T) {
  await AsyncStorage.setItem(key, JSON.stringify(value));
}

export async function loadProfile(): Promise<UserProfile | null> {
  return safeGet<UserProfile | null>(PROFILE_KEY, null);
}

export async function saveProfile(profile: UserProfile | null) {
  if (profile === null) {
    await AsyncStorage.removeItem(PROFILE_KEY);
    return;
  }
  await safeSet(PROFILE_KEY, profile);
}

export async function loadHistory(): Promise<ScanRecord[]> {
  return safeGet<ScanRecord[]>(HISTORY_KEY, []);
}

export async function saveHistory(history: ScanRecord[]) {
  await safeSet(HISTORY_KEY, history);
}

export async function resetAllLocalData() {
  await AsyncStorage.multiRemove([PROFILE_KEY, HISTORY_KEY]);
}
