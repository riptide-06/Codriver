/** Claude charges one token per 28 by 28 pixel patch, so size frames with that in mind. */
export const PATCH = 28;
/** 46 patches. Sharp enough to read a normal UI, about 1,200 tokens on a 16:9 screen. */
export const LONG_EDGE = 1288;

export function fitFrame(w: number, h: number, long = LONG_EDGE): { w: number; h: number } {
  const k = Math.min(1, long / Math.max(w, h));
  return { w: Math.max(1, Math.round(w * k)), h: Math.max(1, Math.round(h * k)) };
}

export function imageTokens(w: number, h: number): number {
  return Math.ceil(w / PATCH) * Math.ceil(h / PATCH);
}

export const GRID_W = 96;
export const GRID_H = 54;

/** RGBA pixels of a tiny copy of the screen, turned into one brightness value per cell. */
export function toGrid(rgba: Uint8ClampedArray | Uint8Array): Uint8Array {
  const out = new Uint8Array(rgba.length / 4);
  for (let i = 0, j = 0; i < rgba.length; i += 4, j++) out[j] = (rgba[i]! * 77 + rgba[i + 1]! * 150 + rgba[i + 2]! * 29) >> 8;
  return out;
}

/** Share of cells that moved by more than a flicker. 0 is the same screen, 1 is a new one. */
export function changed(a: Uint8Array | null, b: Uint8Array, flicker = 7): number {
  if (!a || a.length !== b.length) return 1;
  let n = 0;
  for (let i = 0; i < b.length; i++) if (Math.abs(a[i]! - b[i]!) > flicker) n++;
  return n / b.length;
}
