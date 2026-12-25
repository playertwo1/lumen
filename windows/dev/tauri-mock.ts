// A stand-in for Tauri in a plain browser, for the dev previews: every command
// answers from `answers` (or null), events can be fired with window.__emit.
// Not shipped in the app.
export {};
type TauriCallback = (e: unknown) => void;
interface MockWindow {
  __answers?: Record<string, unknown>;
  __TAURI_INTERNALS__?: {
    transformCallback: (callback: TauriCallback) => number;
    invoke: (cmd: string, args?: Record<string, unknown>) => Promise<unknown>;
    metadata: {
      currentWindow: { label: string };
      currentWebview: { label: string; windowLabel: string };
    };
  };
  __emit?: (event: string, payload: unknown) => void;
  [key: `_${number}`]: TauriCallback | undefined;
}
const mockWindow = window as unknown as MockWindow;
const listeners = new Map<string, TauriCallback>();
const answers: Record<string, unknown> = mockWindow.__answers ?? {};
let cb = 0;
mockWindow.__TAURI_INTERNALS__ = {
  transformCallback: (callback: TauriCallback) => {
    const id = ++cb;
    mockWindow[`_${id}`] = callback;
    return id;
  },
  invoke: async (cmd: string, args?: Record<string, unknown>) => {
    if (cmd === "plugin:event|listen" && args) {
      const handler = args.handler;
      const fn =
        (typeof handler === "number" ? mockWindow[`_${handler}`] : undefined) ??
        (handler as TauriCallback);
      if (typeof args.event === "string" && typeof fn === "function") {
        listeners.set(args.event, fn);
      }
      return listeners.size;
    }
    if (cmd === "plugin:event|unlisten") return null;
    const a = answers[cmd];
    if (typeof a === "function") {
      return (a as (arg: unknown) => unknown)(args);
    }
    return a ?? null;
  },
  metadata: {
    currentWindow: { label: "hub" },
    currentWebview: { label: "hub", windowLabel: "hub" },
  },
};
Object.assign(window, {
  __TAURI_EVENT_PLUGIN_INTERNALS__: { unregisterListener: () => {} },
});
mockWindow.__emit = (event: string, payload: unknown) =>
  listeners.get(event)?.({ event, id: 0, payload });
