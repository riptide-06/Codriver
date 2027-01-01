/** Claude names keys the way Linux does ("Return", "ctrl+s"). robotjs has its own names. */
const NAMES: Record<string, string> = {
  return: 'enter', enter: 'enter', kp_enter: 'enter', esc: 'escape', escape: 'escape', tab: 'tab', space: 'space',
  backspace: 'backspace', delete: 'delete', del: 'delete', insert: 'insert', home: 'home', end: 'end',
  page_up: 'pageup', pageup: 'pageup', prior: 'pageup', page_down: 'pagedown', pagedown: 'pagedown', next: 'pagedown',
  up: 'up', down: 'down', left: 'left', right: 'right', print: 'printscreen',
  minus: '-', plus: '+', equal: '=', comma: ',', period: '.', slash: '/', backslash: '\\', semicolon: ';',
  apostrophe: "'", bracketleft: '[', bracketright: ']', grave: '`',
};
const MODS: Record<string, string> = {
  ctrl: 'control', control: 'control', control_l: 'control', alt: 'alt', option: 'alt', opt: 'alt', shift: 'shift', shift_l: 'shift',
  cmd: 'command', command: 'command', super: 'command', super_l: 'command', meta: 'command', win: 'command',
};

export interface Chord {
  key: string | null;
  mods: string[];
}

export function chord(combo: string): Chord {
  // "ctrl++" means control and the plus key.
  const parts = combo.trim().replace(/\+\+$/, '+plus').split('+').map((p) => p.trim()).filter(Boolean);
  const mods: string[] = [];
  let key: string | null = null;
  for (const p of parts) {
    const low = p.toLowerCase();
    const mod = MODS[low];
    if (mod) {
      if (!mods.includes(mod)) mods.push(mod);
    } else {
      key = NAMES[low] ?? (/^f\d{1,2}$/.test(low) ? low : p.length === 1 ? low : null);
      if (key === null) throw new Error(`I don't know a key called "${p}"`);
      if (p.length === 1 && p !== low && !mods.includes('shift')) mods.push('shift');
    }
  }
  return { key, mods };
}
