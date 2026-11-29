import { normalizeSettings, type Settings } from './settings';

// storage.local only: settings never sync to another device or account.
const KEY = 'settings';

export async function loadSettings(): Promise<Settings> {
  const stored = (await browser.storage.local.get(KEY))[KEY] as unknown;
  const settings = normalizeSettings(stored);
  // Older versions also kept a hospital-system URL and API key here (the removed Fill tab). Drop them for good.
  if (typeof stored === 'object' && stored !== null && Object.keys(stored).some((k) => !(k in settings))) {
    await browser.storage.local.set({ [KEY]: settings });
  }
  return settings;
}

/** Merges a patch into the saved settings. */
export async function saveSettings(patch: Partial<Settings>): Promise<Settings> {
  const next = normalizeSettings({ ...(await loadSettings()), ...patch });
  await browser.storage.local.set({ [KEY]: next });
  return next;
}
