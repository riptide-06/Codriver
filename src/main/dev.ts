import { app } from 'electron';
import { appendFileSync, readFileSync } from 'node:fs';
import type { Settings } from '../shared/types';

/** Test hooks. They only exist when the app runs from source with CODRIVER_DEV pointing at a JSON file. */
export interface Dev {
  apiBase?: string;
  apiKey?: string;
  planEnv?: Record<string, string>;
  settings?: Partial<Settings>;
  voiceDir?: string;
  autostart?: boolean;
  log?: string;
  ready?: (x: unknown) => void;
}

const file = process.env.CODRIVER_DEV;
export const dev: Dev | null = file && !app.isPackaged ? (JSON.parse(readFileSync(file, 'utf8')) as Dev) : null;

export function devLog(kind: string, data?: unknown): void {
  if (dev?.log) appendFileSync(dev.log, `${JSON.stringify({ at: Date.now(), kind, data })}\n`);
}
