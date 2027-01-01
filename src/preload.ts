import { contextBridge, ipcRenderer } from 'electron';

/** The only door between the windows and the rest of the app. Anything not listed here cannot get through. */
const IN = ['view', 'lines', 'marks', 'ghost', 'question', 'levels', 'settings', 'health', 'grab', 'baseline', 'display', 'mic', 'hush', 'voices', 'backdrop', 'bubble'];
const OUT = ['tick', 'levels', 'played', 'sensor-state', 'typed', 'toggle', 'mode', 'mute', 'stop', 'expand', 'answer', 'open-settings', 'open-pane', 'clear', 'sensor-ready', 'quit', 'backdrop'];
const ASK = ['get-settings', 'set-settings', 'set-key', 'test-credits', 'test-plan', 'sign-in', 'health', 'try-voice'];

contextBridge.exposeInMainWorld('cod', {
  on(channel: string, fn: (data: unknown) => void) {
    if (IN.includes(channel)) ipcRenderer.on(channel, (_e, d) => fn(d));
  },
  send(channel: string, data?: unknown) {
    if (OUT.includes(channel)) ipcRenderer.send(channel, data);
  },
  ask(channel: string, data?: unknown): Promise<unknown> {
    return ASK.includes(channel) ? ipcRenderer.invoke(channel, data) : Promise.reject(new Error('Not allowed'));
  },
  /** The sensor window answers picture requests by id. */
  reply(id: number, data: unknown) {
    ipcRenderer.send('grabbed', { id, data });
  },
});

ipcRenderer.on('voice-port', (e) => window.postMessage('voice-port', '*', [...e.ports]));
