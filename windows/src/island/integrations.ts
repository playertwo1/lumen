// Integration events → island state. Port of the `handle…` methods in the Swift
// pollers: a genuinely new item flips the pill to finished/error, badges it when
// the pill isn't focused, plays a sound, and clears itself after 60 s.

import { onEvent, Bridge, type IntegrationUpdate } from "../core/bridge";
import type { FalaHost } from "../core/bom-dia";
import { gitHubAlert, type GitHubEvent } from "../core/github";
import { availablePills } from "../core/pills";
import { GithubContaBridge } from "../core/github-conta";
import { Sound } from "../core/sound";
import { State } from "../core/state";
import type { Island } from "./island";
import { MAIL_ID } from "../core/mail";
import { portao } from "./atencao";
import { NOMES_FONTE } from "../core/atencao";

const GITHUB = "integration_github";

const clearTimers = new Map<string, number>();
let activeIsland: Island | null = null;

async function podeAvisarIntegracao(
  alertType: "mail" | "integracao",
  targetHash?: string,
  host?: FalaHost,
): Promise<boolean> {
  const decision = await Bridge.proativoPodeAvisar(alertType, targetHash);
  if (decision?.resumeNotice) {
    const { Falas } = await import("../core/bom-dia");
    await Falas.receberAutoPausa(host);
  }
  if (decision && !decision.allowed) {
    void Bridge.proativoRegistrar(alertType, "pulou", targetHash);
    return false;
  }
  return true;
}

export function registerIntegrationHandlers(island: Island) {
  activeIsland = island;
  void onEvent<IntegrationUpdate>("integration", (update) =>
    handle(island, update),
  );
  void onEvent<GitHubEvent[]>("github-alerts", (events) =>
    handleGitHubAlerts(events, island),
  );
  void onEvent<null>("github-account-changed", () => {
    void refreshConfigured();
  });
  void onEvent<{ key: string; present: boolean }>("secrets-changed", () => {
    void refreshConfigured();
  });
  void refreshConfigured();
  State.subscribe(refreshGitHubWhenShown);
  State.subscribe(handleMailAlertWhenShown);
  State.subscribe(handleIntegrationAlertWhenShown);
}

function nomeIntegracao(id: string): string {
  switch (id) {
    case "integration_stripe":
      return "Stripe";
    case "integration_vercel":
      return "Vercel";
    case GITHUB:
      return "GitHub";
    default:
      return NOMES_FONTE.integracao;
  }
}

/**
 * AppState.handleGitHubEvents: the loudest event sets the badge — only while the
 * GitHub pill isn't the one on screen — and plays its sound. Unlike the other
 * integrations it leaves Mochi's state alone and the badge stays until the pill
 * is focused, as on macOS.
 */
export function handleGitHubAlerts(events: GitHubEvent[], host?: FalaHost) {
  if (State.paused) return;
  const alert = gitHubAlert(events);
  if (!alert) return;
  const task = State.tasks.find((t) => t.id === GITHUB);
  if (!task) return;
  void podeAvisarIntegracao(
    "integracao",
    GITHUB,
    host ?? activeIsland ?? undefined,
  ).then((allowed) => {
    if (!allowed) return;
    const deliver = () => {
      if (State.focusId !== GITHUB) task.pillBadge = alert.badge;
      Sound.play(alert.sound);
      activeIntegrationAlerts.add(GITHUB);
      void Bridge.proativoRegistrar("integracao", "mostrou", GITHUB);
      State.notify();
    };
    void portao(
      { fonte: "integracao", app: "GitHub", conversa: alert.badge },
      deliver,
      false,
    ).then((decisao) => {
      if (decisao !== "fila") deliver();
    });
  });
}

let gitHubShown = false;
let mailAlertActive = false;
const activeIntegrationAlerts = new Set<string>();

/** @internal Reinicia o estado de alerta de e-mail e integrações ativo na ilha (uso em testes). */
export function resetMailAlertState() {
  mailAlertActive = false;
  activeIntegrationAlerts.clear();
  for (const timer of clearTimers.values()) {
    window.clearTimeout(timer);
  }
  clearTimers.clear();
}

/** Indica se há um alerta ativo de integração aguardando atenção na ilha. */
export function isIntegrationAlertActive(id: string): boolean {
  return activeIntegrationAlerts.has(id);
}

/** Registra dispensa ou silêncio de um alerta de integração na ilha e limpa o badge/estado local. */
export function recordIntegrationAlertAction(
  id: string,
  outcome: "dispensou" | "calou",
) {
  const existing = clearTimers.get(id);
  if (existing != null) {
    window.clearTimeout(existing);
    clearTimers.delete(id);
  }
  activeIntegrationAlerts.delete(id);
  const task = State.tasks.find((x) => x.id === id);
  if (task) {
    if (task.state === "finished" || task.state === "error") {
      task.state = "idle";
      task.steps = [];
      task.stepIndex = 0;
    }
    task.pillBadge = null;
  }
  void Bridge.proativoRegistrar("integracao", outcome, id);
  State.notify();
}

/** Registra uma ação explícita do usuário na pílula de e-mail pessoal (`clicou`, `dispensou` ou `calou`). */
export function recordMailAlertAction(
  outcome: "clicou" | "dispensou" | "calou",
) {
  mailAlertActive = false;
  void Bridge.proativoRegistrar("mail", outcome);
}

/** Quando o dono abre a pílula de e-mail após um alerta novo, registra `clicou` uma única vez. */
function handleMailAlertWhenShown() {
  if (!mailAlertActive) return;
  if (State.mode === "expanded" && State.focusTask?.id === MAIL_ID) {
    recordMailAlertAction("clicou");
  }
}

/** Quando o dono abre uma pílula de integração (Stripe, Vercel, GitHub) após alerta, registra `clicou`. */
function handleIntegrationAlertWhenShown() {
  if (activeIntegrationAlerts.size === 0 || State.mode !== "expanded") return;
  const focusId = State.focusTask?.id;
  if (focusId && activeIntegrationAlerts.delete(focusId)) {
    void Bridge.proativoRegistrar("integracao", "clicou", focusId);
  }
}

/** The GitHub card just came on screen (focused, island opened): refresh it if stale. */
function refreshGitHubWhenShown() {
  const shown = State.mode === "expanded" && State.focusTask?.id === GITHUB;
  if (shown && !gitHubShown) void Bridge.githubRefresh("pulse");
  gitHubShown = shown;
}

/**
 * Whether each pill is connected, so its idle card can say so: a key in the
 * credential store for a service or a chat provider, the hooks in place for a
 * pill fed by hook events (Mac #183), nothing at all for Claude Desktop.
 */
export async function refreshConfigured() {
  const hooks = (await Bridge.agentHooksStatus()) ?? null;
  for (const def of availablePills(State.os)) {
    let configured: boolean;
    switch (def.connect.kind) {
      case "key":
        configured = (await Bridge.keyReady(def.connect.key)) ?? false;
        // O GitHub também conta quando o GitHub CLI (`gh`) está logado e escolhido: aí não há chave colada.
        if (!configured && def.id === GITHUB) configured = await ghLogado();
        break;
      case "keys": {
        const checks = await Promise.all(
          def.connect.keys.map((key) => Bridge.keyReady(key)),
        );
        configured = checks.every((ready) => ready === true);
        break;
      }
      case "hooks":
        // Without an answer from Rust (a plain browser), the Claude Code pill
        // falls back to what the settings say about its hooks.
        configured =
          hooks?.[def.id] ??
          (def.id === "integration_claude"
            ? State.settings.hooksInstalled
            : false);
        break;
      case "server":
        // A local model server counts once the chat is connected to it.
        configured = State.settings[def.connect.field] !== "";
        break;
      case "none":
        configured = true;
        break;
    }
    const info = State.integrations[def.id] ?? {
      data: {},
      error: null,
      loaded: false,
      configured: false,
    };
    State.integrations[def.id] = configured
      ? { ...info, configured }
      : { data: {}, error: null, loaded: false, configured: false };
  }
  State.notify();
}

/** O `gh` está escolhido e logado (a conta que o painel mostra como conectada). */
async function ghLogado(): Promise<boolean> {
  const res = await GithubContaBridge.estado();
  return res.ok && res.value?.fonte === "gh" && res.value?.gh === "logado";
}

/** Only the hook-driven pills, for when the island opens: a few small file reads. */
export async function refreshHookPills() {
  const hooks = await Bridge.agentHooksStatus();
  if (!hooks) return;
  for (const [id, present] of Object.entries(hooks)) {
    const info = State.integrations[id] ?? {
      data: {},
      error: null,
      loaded: false,
      configured: false,
    };
    State.integrations[id] = { ...info, configured: present };
  }
  State.notify();
}

/** @internal Handler de atualização de integração (exportado para testes). */
export function handleIntegrationUpdate(
  island: Island,
  update: IntegrationUpdate,
) {
  handle(island, update);
}

function handle(island: Island, update: IntegrationUpdate) {
  if (State.paused) return;

  const previous = State.integrations[update.id];
  // Um erro parcial do GitHub (ex.: uma organização com SSO) vem junto com os dados
  // que chegaram: esses dados têm de ir para a tela, não o erro sozinho.
  const hasData = Object.keys(update.data).length > 0;
  const hasGitHubData =
    update.id === GITHUB &&
    (update.data.pulse != null || update.data.totalRepos != null);
  const keepsData = !update.error || hasGitHubData;
  State.integrations[update.id] = {
    data: keepsData ? update.data : (previous?.data ?? {}),
    error: update.error,
    loaded: keepsData ? hasData : (previous?.loaded ?? false),
    configured: hasGitHubData ? true : (previous?.configured ?? true),
  };

  const event = update.event;
  if (event?.success && update.id === MAIL_ID) {
    void podeAvisarIntegracao("mail", undefined, island).then((allowed) => {
      if (!allowed) return;
      // O e-mail novo passa pelo portão de atenção: com a ilha calada, espera e sai no resumo ao voltar.
      const pop = () => {
        popEvent(island, update);
        mailAlertActive = true;
        void Bridge.proativoRegistrar("mail", "mostrou");
      };
      void portao(
        { fonte: "mail", app: NOMES_FONTE.mail, conversa: event.label },
        pop,
        false,
      ).then((decisao) => {
        if (decisao !== "fila") pop();
      });
    });
  } else if (event) {
    void podeAvisarIntegracao("integracao", update.id, island).then(
      (allowed) => {
        if (!allowed) return;
        const pop = () => {
          popEvent(island, update);
          activeIntegrationAlerts.add(update.id);
          void Bridge.proativoRegistrar("integracao", "mostrou", update.id);
        };
        void portao(
          {
            fonte: "integracao",
            app: nomeIntegracao(update.id),
            conversa: event.label,
          },
          pop,
          false,
        ).then((decisao) => {
          if (decisao !== "fila") pop();
        });
      },
    );
  }

  State.notify();
}

function popEvent(island: Island, update: IntegrationUpdate) {
  const event = update.event;
  if (event) {
    const task = State.tasks.find((t) => t.id === update.id);
    if (task) {
      task.state = event.success ? "finished" : "error";
      task.steps = event.detail ? [event.label, event.detail] : [event.label];
      task.stepIndex = task.steps.length - 1;
      if (State.focusId !== update.id) {
        task.pillBadge = event.success ? "finished" : "error";
      }
      Sound.play(event.success ? "finish" : "error");
      // Same as the Swift pollers: show the compact island so the badge is seen,
      // but never steal the screen for a successful deploy.
      island.reveal();

      const existing = clearTimers.get(update.id);
      if (existing != null) window.clearTimeout(existing);
      clearTimers.set(
        update.id,
        window.setTimeout(() => {
          clearTimers.delete(update.id);
          activeIntegrationAlerts.delete(update.id);
          const t = State.tasks.find((x) => x.id === update.id);
          if (!t || (t.state !== "finished" && t.state !== "error")) return;
          t.state = "idle";
          t.steps = [];
          t.stepIndex = 0;
          t.pillBadge = null;
          State.notify();
        }, 60_000),
      );
    }
  }
  State.notify();
}
