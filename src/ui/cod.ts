export interface Cod {
  on<T>(channel: string, fn: (data: T) => void): void;
  send(channel: string, data?: unknown): void;
  ask<T>(channel: string, data?: unknown): Promise<T>;
  reply(id: number, data: unknown): void;
}
export const cod = (window as unknown as { cod: Cod }).cod;
export const $ = <T extends Element = HTMLElement>(q: string) => document.querySelector(q) as T;

// A small picture of the screen behind this window arrives a few times a second. Blurred, it is what makes the glass frosted.
cod?.on<{ url: string; light: number }>('backdrop', ({ url, light }) => {
  const root = document.documentElement;
  root.classList.toggle('shot', !!url);
  if (!url) {
    root.style.removeProperty('--shot');
    root.style.removeProperty('--veil');
    return;
  }
  root.style.setProperty('--shot', `url(${url})`);
  // Clear over dark, smoked over bright, so white text can always be read.
  root.style.setProperty('--veil', `rgba(12, 14, 18, ${(0.12 + 0.6 * Math.min(1, Math.max(0, light))).toFixed(2)})`);
});
