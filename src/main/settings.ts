import { safeStorage } from 'electron';
import { existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { DEFAULTS, type Settings } from '../shared/types';

export function loadSettings(dir: string): Settings {
  try {
    return { ...DEFAULTS, ...(JSON.parse(readFileSync(join(dir, 'settings.json'), 'utf8')) as Partial<Settings>) };
  } catch {
    return { ...DEFAULTS };
  }
}

export function saveSettings(dir: string, s: Settings): void {
  writeFileSync(join(dir, 'settings.json'), JSON.stringify(s, null, 2));
}

/** The API key is encrypted by the system (Keychain on a Mac, DPAPI on Windows) and never shown again. */
export function saveKey(dir: string, key: string): void {
  if (!safeStorage.isEncryptionAvailable()) throw new Error('This computer has no secure storage, so the key was not saved.');
  writeFileSync(join(dir, 'key.bin'), safeStorage.encryptString(key), { mode: 0o600 });
}

/** A key sitting in your shell is ignored on purpose. It may belong to an account that bills you. */
export function loadKey(dir: string): string | null {
  const f = join(dir, 'key.bin');
  try {
    return existsSync(f) ? safeStorage.decryptString(readFileSync(f)) : null;
  } catch {
    return null;
  }
}

export function clearKey(dir: string): void {
  rmSync(join(dir, 'key.bin'), { force: true });
}
