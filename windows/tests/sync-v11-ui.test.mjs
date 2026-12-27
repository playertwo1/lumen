// UI do sync v1.1 (F12-06h): botão de enviar notas anteriores e aviso de bloqueio de atalhos.

import { beforeEach, test } from "node:test";
import assert from "node:assert/strict";
import { tick as flush } from "./helpers.mjs";
import { installFakeDom } from "./fakedom.mjs";
import { internals, resetCalls } from "./tauri.mjs";

beforeEach(resetCalls);

const { root } = installFakeDom();
document.addEventListener = () => {};
window.addEventListener ??= () => {};
document.documentElement = { lang: "pt-BR" };
document.visibilityState = "hidden";
globalThis.__TAURI_EVENT_PLUGIN_INTERNALS__ = { unregisterListener() {} };
Object.getPrototypeOf(root()).prepend = function (...nodes) {
  for (const node of nodes) node.parentNode = this;
  this.childNodes.unshift(...nodes);
};

const { notesPage } = await import("../src/hub/pages/notes.ts");
const { tasksPage } = await import("../src/hub/pages/tasks.ts");
const originalInvoke = internals.invoke;

function findByAttr(node, attr, value) {
  if (!node) return null;
  if (node.getAttribute?.(attr) === value) return node;
  for (const child of node.childNodes ?? []) {
    const found = findByAttr(child, attr, value);
    if (found) return found;
  }
  return null;
}

function collectText(node) {
  if (!node) return "";
  let out = typeof node.textContent === "string" ? node.textContent : "";
  for (const child of node.childNodes ?? []) {
    out += " " + collectText(child);
  }
  return out;
}

test("notesPage: botão de notas anteriores fica oculto sem peer_info com note e aparece com contagem quando suportado", async (t) => {
  t.mock.method(globalThis, "setInterval", () => 1);
  t.mock.method(globalThis, "clearInterval", () => {});

  const makeCtx = () => ({
    onLeave: null,
    hero: () => root(),
    navigate: () => {},
    status: { models: { whisper: { state: "ready" } } },
    addCleanup(fn) {
      const prev = this.onLeave;
      this.onLeave = () => {
        fn();
        prev?.();
      };
    },
  });

  // 1) Par não anuncia `note` -> oculto
  let enqueued = 0;
  internals.invoke = async (cmd) => {
    if (cmd === "notes_list")
      return { notes: [], recording: null, working: [] };
    if (cmd === "personas_state")
      return {
        personas: [],
        settings: { enableCharacterComment: true, maxCommentCharacters: 3 },
      };
    if (cmd === "notes_templates_list") return [];
    if (cmd === "notes_sync_older_status")
      return { peerSupportsNote: false, olderCount: 4 };
    if (cmd === "notes_enqueue_older_notes") {
      enqueued++;
      return 4;
    }
    return null;
  };
  try {
    const page1 = root();
    const ctx1 = makeCtx();
    await notesPage(page1, ctx1);
    await flush();
    const btn1 = findByAttr(page1, "data-testid", "notes-send-older");
    assert.ok(btn1);
    assert.equal(btn1.parentNode.hidden, true);
    ctx1.onLeave?.();

    // 2) Par anuncia `note` com 3 notas anteriores -> visível, confirmação e envio
    let statusCalls = 0;
    internals.invoke = async (cmd) => {
      if (cmd === "notes_list")
        return { notes: [], recording: null, working: [] };
      if (cmd === "personas_state")
        return {
          personas: [],
          settings: { enableCharacterComment: true, maxCommentCharacters: 3 },
        };
      if (cmd === "notes_templates_list") return [];
      if (cmd === "notes_sync_older_status") {
        statusCalls++;
        return statusCalls === 1
          ? { peerSupportsNote: true, olderCount: 3 }
          : { peerSupportsNote: true, olderCount: 0 };
      }
      if (cmd === "notes_enqueue_older_notes") {
        enqueued++;
        return 3;
      }
      return null;
    };
    const page2 = root();
    const ctx2 = makeCtx();
    await notesPage(page2, ctx2);
    await flush();
    const btn2 = findByAttr(page2, "data-testid", "notes-send-older");
    assert.ok(btn2);
    assert.equal(btn2.parentNode.hidden, false);
    assert.match(btn2.textContent, /Enviar notas anteriores ao celular \(3\)/);

    // Clicar abre confirmação inline com a contagem
    if (typeof btn2.fire === "function") btn2.fire("click");
    else btn2.onclick?.();
    await flush();
    const wrapText = collectText(btn2.parentNode);
    assert.match(wrapText, /Enviar 3 notas anteriores ao celular\?/);
    assert.equal(enqueued, 0, "não deve enviar antes de confirmar");

    // Confirmar chama notes_enqueue_older_notes
    const confirmBtn = btn2.parentNode
      .find("button")
      .find((el) => el?.textContent?.trim() === "Enviar");
    assert.ok(confirmBtn, "botão de confirmação deve existir");
    if (typeof confirmBtn.fire === "function") confirmBtn.fire("click");
    else confirmBtn.onclick?.();
    await flush();
    await flush();
    assert.equal(enqueued, 1);
    assert.match(
      collectText(btn2.parentNode),
      /3 notas anteriores colocadas na fila de envio\./,
    );
    ctx2.onLeave?.();
  } finally {
    internals.invoke = originalInvoke;
  }
});

test("tasksPage: exibe aviso quando todo_shortcuts_status indica bloqueio", async () => {
  internals.invoke = async (cmd) => {
    if (cmd === "tasks_state") {
      return {
        items: [],
        shortcuts: {
          enabled_date_shortcuts: ["today"],
          time_shortcuts_minutes: [540, 840],
          default_alert_minutes: 20,
        },
        windows_notifications_available: true,
        voice_ready: false,
        recording: false,
        quarantined_file: null,
        sync: {
          state: "saved_on_pc",
          paired: true,
          device_id: "pc-1",
          pending_outbox: 0,
          pending_peer: 0,
          last_synced_at: null,
          last_error: null,
          quarantined_count: 0,
          poison_count: 0,
          revoked: false,
          conflicts: [],
          unsynced_item_ids: [],
        },
        todo_shortcuts_status: {
          blocked: true,
          warning:
            "Para sincronizar os atalhos do Todo, configure exatamente 3 horários distintos (00:00–23:59).",
        },
      };
    }
    return null;
  };
  try {
    const page = root();
    const ctx = { onLeave: null };
    await tasksPage(page, ctx);
    await flush();
    assert.match(collectText(page), /3 horários distintos/);
    ctx.onLeave?.();
  } finally {
    internals.invoke = originalInvoke;
  }
});
