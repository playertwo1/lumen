// WhatsApp's reports → the page (src-tauri/src/whatsapp). The parts of WhatsAppController.swift that
// touch the island: a new message lights the pill with the conversation's name (never the text),
// Mochi smiles and the "pop" sound plays — once for a burst, not ten times — and the pill goes back
// to idle a minute later; the pill gets its small red dot while the gateway is down.

import { Bridge, onEvent } from "../core/bridge";
import { State } from "../core/state";
import { WHATSAPP_ID, WhatsApp, type WaIslandView } from "../core/whatsapp";
import { portao } from "./atencao";
import { createPillAlert, type PillAlertHost } from "./pill-alert";

export type WhatsAppHost = PillAlertHost;

export type WaPillEvent =
  | { kind: "message"; name: string }
  | { kind: "read" }
  | { kind: "reset" };

/** A burst of messages is one reaction. */
const ANNOUNCE_GAP_MS = 4_000;

let lastAnnounce = -Infinity;
const pillAlert = createPillAlert(WHATSAPP_ID);

export function registerWhatsAppHandlers(island: WhatsAppHost) {
  void onEvent<WaIslandView>("whatsapp", applyWhatsApp);
  void onEvent<WaPillEvent>("whatsapp-pill", (e) => {
    // Uma mensagem nova só aparece se a ilha pode aparecer (tela desbloqueada, sem apresentação, tela cheia
    // ou "não perturbe"); senão espera na fila de atenção e sai no resumo ao voltar.
    if (e.kind === "message") {
      void portao(
        { fonte: "whatsapp", app: "WhatsApp", conversa: e.name },
        () => handlePillEvent(island, e),
        false,
      ).then((decisao) => {
        if (decisao !== "fila") handlePillEvent(island, e);
      });
    } else {
      handlePillEvent(island, e);
    }
  });
  void Bridge.whatsappIsland().then((view) => {
    if (view) applyWhatsApp(view);
  });
}

/** A report from Rust: the card redraws, the pill's red dot follows the gateway. */
export function applyWhatsApp(view: WaIslandView) {
  const wasDown = WhatsApp.view.down;
  WhatsApp.view = view;
  const t = pillAlert.task();
  if (t && view.down !== wasDown) {
    if (view.down) t.pillBadge = "error";
    else if (t.pillBadge === "error") t.pillBadge = null;
  }
  State.notify();
}

export function handlePillEvent(
  island: WhatsAppHost,
  e: WaPillEvent,
  now = performance.now(),
) {
  const t = pillAlert.task();
  if (!t) return;
  switch (e.kind) {
    case "message": {
      if (State.paused) return;
      const announce = now - lastAnnounce > ANNOUNCE_GAP_MS;
      if (announce) lastAnnounce = now;
      pillAlert.light(island, e.name, { announce, reveal: true });
      break;
    }
    case "read":
      if (t.pillBadge === "finished") t.pillBadge = null;
      break;
    case "reset":
      pillAlert.reset();
      break;
  }
  State.notify();
}
