import type { UserSettings } from '@/types';

const STORAGE_KEY = 'toby_settings';

const DEFAULT_SETTINGS: UserSettings = {
  zipCode: '',
  favoriteStores: [],
  email: '',
};

export function loadSettings(): UserSettings {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return DEFAULT_SETTINGS;
    const parsed = JSON.parse(raw) as Partial<UserSettings>;
    return {
      zipCode: parsed.zipCode ?? '',
      favoriteStores: parsed.favoriteStores ?? [],
      email: parsed.email ?? '',
    };
  } catch {
    return DEFAULT_SETTINGS;
  }
}

export function saveSettings(settings: UserSettings): void {
  localStorage.setItem(STORAGE_KEY, JSON.stringify(settings));
}
