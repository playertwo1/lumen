// Página "Cartões de ação" do Hub (OpenBot no Lúmen 01), só com o piloto ligado (ver shell.ts).
// Duas partes separadas: (1) o cartão de CI em LEITURA, de uma fixture sintética, e (2) um cenário de ação
// SIMULADA com alvo exato, motivo, selo Simulação, Permitir uma vez / Negar e recibo. Nada aqui executa algo
// real nem chama rede. O texto de checks, motivo e alvo entra sempre como texto (textContent), nunca como HTML.

import {
  type ActionCard,
  ActionCardsBridge,
  type CiSnapshot,
  type DemoScenario,
  projectActionCard,
  projectCiCard,
  type Tone,
} from "../../core/action-cards";
import {
  alertBanner,
  resetBannerDedupe,
  statusBanner,
} from "../../core/live-region";
import { clear, h } from "../../views/dom";
import type { HubContext } from "../shell";
import {
  button,
  card,
  emptyState,
  errorState,
  label,
  loadingState,
  segmented,
} from "../ui";

const SCENARIOS: [DemoScenario, string][] = [
  ["success", "Confirma"],
  ["failure", "Falha"],
  ["indeterminate", "Indeterminado"],
];

function chip(text: string, tone: Tone | "sim"): HTMLElement {
  return h("span", { class: `hub-tag ac-chip ac-${tone}`, text });
}

export async function actionCardsPage(page: HTMLElement, ctx: HubContext) {
  const refreshButton = button("Atualizar", () => void loadCi(), "", true);
  page.append(
    ctx.hero(
      "actionCards",
      "Cartões de ação",
      "Piloto: leitura de CI e uma ação simulada com prévia e recibo. Nada é executado de verdade.",
      [refreshButton],
      true,
    ),
  );

  // ── 1. CI em leitura ──
  const ciBody = h("div", { class: "ac-stack" });
  page.append(label("Execuções de CI (leitura)"), card(ciBody));
  let snapshot: CiSnapshot | null | undefined;

  function drawCi() {
    clear(ciBody);
    const view = projectCiCard(snapshot, Date.now());
    if (view.state === "loading") {
      resetBannerDedupe("ac-ci-state", "polite");
      const loadingCard = loadingState(view.message);
      loadingCard.classList.add("hub-state-compact");
      loadingCard.append(
        h(
          "div",
          {
            "aria-hidden": "true",
            style:
              "width:100%;max-width:420px;display:flex;flex-direction:column;gap:8px;margin-top:6px",
          },
          h("div", { class: "hub-sk", style: "height:12px;width:64%" }),
          h("div", { class: "hub-sk", style: "height:10px;width:46%" }),
        ),
      );
      ciBody.append(loadingCard);
      return;
    }
    if (view.state === "empty") {
      resetBannerDedupe("ac-ci-state", "polite");
      const empty = emptyState("Nenhuma execução de CI", view.message);
      empty.classList.add("hub-state-compact");
      ciBody.append(empty);
      return;
    }
    if (view.state === "failed") {
      resetBannerDedupe("ac-ci-state", "polite");
      const errCard = errorState(
        "Não foi possível ler as execuções de CI",
        view.message,
        () => void loadCi(),
        "Tentar de novo",
      );
      errCard.classList.add("hub-state-compact");
      ciBody.append(errCard);
      return;
    }
    if (view.state === "stale") {
      ciBody.append(
        statusBanner({
          class: "hub-note ac-state ac-state-stale",
          text: view.message,
          dedupeKey: "ac-ci-state",
        }),
      );
    } else {
      resetBannerDedupe("ac-ci-state", "polite");
    }
    for (const row of view.rows) {
      const head = h(
        "div",
        { class: "ac-head" },
        chip(row.label, row.tone),
        h("b", { text: `${row.repo} · ${row.workflow} · ${row.job}` }),
      );
      const meta = h("div", {
        class: "hub-note",
        text: `SHA ${row.shortSha} · ${row.finishedLabel} · Fonte: ${view.sourceLabel}`,
      });
      const item = h(
        "div",
        { class: "ac-run" },
        head,
        meta,
        h("div", { class: "hub-note ac-summary", text: row.summary }),
      );
      if (row.url) {
        const url = row.url;
        item.append(
          button(
            "Abrir no GitHub",
            () => void ActionCardsBridge.openLink(url),
            "",
            true,
          ),
        );
      }
      ciBody.append(item);
    }
    ciBody.append(
      h("div", {
        class: "hub-note",
        text: `Lido às ${view.fetchedLabel}. Fonte: ${view.sourceLabel}.`,
      }),
    );
  }

  async function loadCi() {
    snapshot = undefined;
    drawCi();
    const r = await ActionCardsBridge.ci();
    snapshot = r.ok
      ? r.value
      : r.error
        ? { source: "", fetchedAtMs: Date.now(), runs: [], error: r.error }
        : null;
    drawCi();
  }

  // ── 2. Ação simulada ──
  const simBody = h("div", { class: "ac-stack" });
  page.append(label("Ação simulada"), card(simBody));
  let scenario: DemoScenario = "success";
  let current: ActionCard | null = null;
  let message = "";
  let timer: number | undefined;
  let busy = false;

  function schedule() {
    window.clearTimeout(timer);
    if (current?.state !== "awaiting") return;
    const id = current.id;
    const wait = Math.max(250, current.deadlineMs - Date.now() + 250);
    timer = window.setTimeout(async () => {
      const fresh = await ActionCardsBridge.get(id);
      if (fresh && current?.id === id) {
        current = fresh;
        drawSim();
      }
    }, wait);
  }

  function drawSim() {
    clear(simBody);
    simBody.append(
      h("div", {
        class: "hub-note",
        text: "Cenário sintético, separado da leitura acima: o cartão abaixo nunca toca no GitHub.",
      }),
      h(
        "div",
        { class: "ac-controls" },
        segmented<DemoScenario>(SCENARIOS, scenario, (s) => {
          scenario = s;
        }),
        button("Propor ação simulada", () => void propose(), "primary", true),
      ),
    );
    if (message) {
      simBody.append(
        alertBanner({
          class: "hub-note ac-error",
          text: message,
          dedupeKey: "ac-sim-err",
        }),
      );
    } else {
      resetBannerDedupe("ac-sim-err", "assertive");
    }
    if (!current) {
      const empty = emptyState(
        "Nenhuma ação simulada aberta",
        "Escolha um cenário acima e clique em Propor ação simulada.",
      );
      empty.classList.add("hub-state-compact");
      simBody.append(empty);
      return;
    }
    const view = projectActionCard(current, Date.now());
    const box = h("div", { class: "ac-card", "data-state": current.state });
    box.append(
      h(
        "div",
        { class: "ac-head" },
        chip(view.badge, "sim"),
        chip(view.stateLabel, view.tone),
        h("b", { text: view.toolLabel }),
      ),
      h("div", { class: "hub-note", text: "Alvo exato" }),
      h("code", { class: "ac-target", text: view.target }),
      h("div", { class: "hub-note", text: "Motivo" }),
      h("div", { class: "ac-reason", text: view.reason }),
    );
    if (current.state === "awaiting")
      box.append(h("div", { class: "hub-note", text: view.expiresLabel }));
    if (view.canDecide && current) {
      const shown = current;
      const actions = h("div", { class: "ac-actions" });
      for (const b of view.buttons) {
        actions.append(
          button(
            b.label,
            () => void decide(shown, b.id),
            b.id === "allow" ? "primary" : "",
            true,
          ),
        );
      }
      box.append(actions);
    }
    if (view.receipt) {
      box.append(
        statusBanner(
          { class: "ac-receipt", dedupeKey: "ac-sim-receipt" },
          h("b", { text: "Recibo" }),
          h("div", { text: view.receipt.message }),
          h("div", { class: "hub-note", text: view.receipt.verification }),
          h("div", {
            class: "hub-note",
            text: `${view.receipt.atLabel} · Simulação`,
          }),
        ),
      );
    } else {
      resetBannerDedupe("ac-sim-receipt", "polite");
    }
    simBody.append(box);
  }

  async function propose() {
    if (busy) return;
    busy = true;
    message = "";
    const r = await ActionCardsBridge.propose(scenario);
    busy = false;
    if (r.ok) current = r.value;
    else message = r.error;
    drawSim();
    schedule();
  }

  async function decide(shown: ActionCard, decision: "allow" | "deny") {
    if (busy) return;
    busy = true;
    message = "";
    drawSim();
    const r = await ActionCardsBridge.decide(shown, decision);
    busy = false;
    if (r.ok) current = r.value;
    else {
      message = r.error;
      current = (await ActionCardsBridge.get(shown.id)) ?? current;
    }
    drawSim();
    schedule();
  }

  // Sair da página com o cartão ainda aguardando cancela, e cancelar não aciona nada.
  ctx.onLeave = () => {
    window.clearTimeout(timer);
    if (current?.state === "awaiting")
      void ActionCardsBridge.decide(current, "cancel");
  };

  drawSim();
  await loadCi();
}
