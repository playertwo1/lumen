// A stand-in for Tauri in a plain browser, for the dev previews: every command
// answers from `answers` (or null), events can be fired with window.__emit.
// Not shipped in the app.
export {};
type Listener = (e: unknown) => void;
type MockWindow = Window & {
  __answers?: Record<string, unknown>;
  __TAURI_INTERNALS__?: unknown;
  __emit?: (event: string, payload: unknown) => void;
  [key: string]: unknown;
};

const win = window as unknown as MockWindow;
const listeners = new Map<string, Listener>();
const answers: Record<string, unknown> = win.__answers ?? {};
let cb = 0;
win.__TAURI_INTERNALS__ = {
  transformCallback: (callback: Listener) => {
    const id = ++cb;
    win[`_${id}`] = callback;
    return id;
  },
  invoke: async (cmd: string, args: Record<string, unknown>) => {
    if (cmd === "plugin:event|listen") {
      const fn = (win[`_${args.handler}`] ?? args.handler) as Listener;
      listeners.set(String(args.event), fn);
      return listeners.size;
    }
    if (cmd === "plugin:event|unlisten") return null;
    const a = answers[cmd];
    if (typeof a === "function")
      return (a as (arg: Record<string, unknown>) => unknown)(args);
    return a ?? null;
  },
  metadata: {
    currentWindow: { label: "hub" },
    currentWebview: { label: "hub", windowLabel: "hub" },
  },
};
win.__emit = (event: string, payload: unknown) =>
  listeners.get(event)?.({ event, id: 0, payload });
