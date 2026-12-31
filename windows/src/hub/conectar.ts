// As telas de "Conectar" só com cliques: o Orbit (acha a pasta sozinho ou abre o seletor de pasta) e
// o assistente do Google Agenda (passos com links, o arquivo .json pelo seletor e "Entrar com
// Google"). Serve ao Hub (Quadro e Agenda) e às Integrações, por isso o botão vem de fora. A parte
// pura e as pontes estão em core/conectar.ts. Segredo nenhum passa por aqui: o Rust lê o arquivo e
// guarda no cofre do sistema. Texto de erro e de caminho entra na tela como texto.

import type { GoogleStatus } from "../core/bridge";
import {
  ConectarBridge,
  fileName,
  friendlyError,
  GOOGLE_STEPS,
  googleStateLabel,
  UNVERIFIED_NOTE,
  wizardPhase,
} from "../core/conectar";
import {
  alertBanner,
  resetBannerDedupe,
  statusBanner,
} from "../core/live-region";
import { clear, h } from "../views/dom";

export type MakeButton = (
  text: string,
  onclick: () => void,
  kind?: "" | "primary" | "danger",
) => HTMLButtonElement;

// ── Google Agenda ─────────────────────────────────────────────────────────────

export interface GoogleWizard {
  el: HTMLElement;
  /** Lê o estado do Google e desenha. */
  start(): Promise<void>;
}

/** O assistente em três passos. `onStatus` recebe o estado novo (para o chip da Agenda ficar verde). */
export function googleWizard(
  btn: MakeButton,
  onStatus: (status: GoogleStatus) => void = () => {},
): GoogleWizard {
  const el = h("div", { class: "gw gw-google" });
  let status: GoogleStatus | null = null;
  let busy = false;
  let error = "";
  let notice = "";
  let candidate: string | null = null;

  const disable = (b: HTMLButtonElement) => {
    b.disabled = busy;
    return b;
  };

  function applyStatus(next: GoogleStatus) {
    status = next;
    onStatus(next);
  }

  async function run(work: () => Promise<void>) {
    if (busy) return;
    busy = true;
    error = "";
    notice = "";
    draw();
    try {
      await work();
    } catch (err) {
      error = friendlyError(err);
    }
    busy = false;
    draw();
  }

  function adopt(next: GoogleStatus | null) {
    if (!next) return;
    applyStatus(next);
    candidate = null;
    notice = "Arquivo guardado no cofre do Windows. Agora é só entrar.";
  }

  const pickFile = () =>
    run(async () => {
      const r = await ConectarBridge.pickClientFile();
      if (!r.ok) throw new Error(r.error);
      adopt(r.value);
    });

  const searchDownloads = () =>
    run(async () => {
      const r = await ConectarBridge.findDownload();
      if (!r.ok) throw new Error(r.error);
      if (!r.value)
        error =
          "Não achei um arquivo client_secret…json em Downloads. Use Escolher o arquivo baixado.";
      candidate = r.value;
    });

  const useCandidate = (path: string) =>
    run(async () => {
      const r = await ConectarBridge.importClientFile(path);
      if (!r.ok) throw new Error(r.error);
      adopt(r.value);
    });

  const signIn = () =>
    run(async () => {
      const r = await ConectarBridge.signIn();
      if (!r.ok) throw new Error(r.error);
      applyStatus(r.value);
    });

  function draw() {
    clear(el);
    const phase = wizardPhase(status);
    el.append(
      h(
        "div",
        { class: "gw-row" },
        h("b", {
          class: "gw-state",
          "data-state": phase === "pronto" ? "on" : "off",
          text: googleStateLabel(status),
        }),
      ),
    );
    if (phase === "pronto") {
      el.append(
        statusBanner({
          class: "hub-note",
          text: "Pronto: a Google Agenda aparece na sua Agenda.",
          dedupeKey: "conectar-google-ready",
        }),
      );
      if (error) {
        el.append(
          alertBanner({
            class: "hub-note gw-error",
            text: error,
            dedupeKey: "conectar-google-err",
          }),
        );
      } else {
        resetBannerDedupe("conectar-google-err", "assertive");
      }
      return;
    }
    resetBannerDedupe("conectar-google-ready", "polite");

    // Passo 1
    el.append(
      h("div", {
        class: "gw-title",
        text: "Passo 1. Criar o acesso no Google (uma vez só)",
      }),
    );
    const list = h("ol", { class: "gw-steps" });
    for (const s of GOOGLE_STEPS) {
      list.append(
        h(
          "li",
          { class: "gw-step", "data-step": s.id },
          h("b", { text: s.title }),
          h("div", { class: "hub-note", text: s.text }),
          disable(btn(s.button, () => void ConectarBridge.openUrl(s.url))),
        ),
      );
    }
    el.append(list, h("div", { class: "hub-note", text: UNVERIFIED_NOTE }));

    // Passo 2
    el.append(
      h("div", {
        class: "gw-title",
        text: "Passo 2. Escolher o arquivo baixado",
      }),
    );
    const files = h(
      "div",
      { class: "gw-row" },
      disable(
        btn(
          "Escolher o arquivo baixado (.json)",
          () => void pickFile(),
          status?.configured ? "" : "primary",
        ),
      ),
      disable(btn("Procurar em Downloads", () => void searchDownloads())),
    );
    el.append(files);
    if (candidate) {
      const path = candidate;
      el.append(
        h(
          "div",
          { class: "gw-row gw-candidate" },
          h("span", {
            class: "hub-note",
            text: `Achei ${fileName(path)} em Downloads. Usar este?`,
          }),
          disable(btn("Usar este", () => void useCandidate(path), "primary")),
          disable(
            btn("Não", () => {
              candidate = null;
              draw();
            }),
          ),
        ),
      );
    }

    // Passo 3
    el.append(
      h("div", { class: "gw-title", text: "Passo 3. Entrar com Google" }),
    );
    const signInBtn = disable(
      btn(
        busy && status?.configured
          ? "Aguardando o navegador…"
          : "Entrar com Google",
        () => void signIn(),
        status?.configured ? "primary" : "",
      ),
    );
    if (!status?.configured) {
      signInBtn.disabled = true;
      el.append(
        signInBtn,
        h("div", {
          class: "hub-note",
          text: "Escolha o arquivo do passo 2 primeiro.",
        }),
      );
    } else {
      el.append(
        signInBtn,
        h("div", {
          class: "hub-note",
          text: "O navegador abre para você entrar com o seu Google e permitir a agenda.",
        }),
      );
    }
    if (notice) {
      el.append(
        statusBanner({
          class: "hub-note",
          text: notice,
          dedupeKey: "conectar-google-notice",
        }),
      );
    } else {
      resetBannerDedupe("conectar-google-notice", "polite");
    }
    if (error) {
      el.append(
        alertBanner({
          class: "hub-note gw-error",
          text: error,
          dedupeKey: "conectar-google-err",
        }),
      );
    } else {
      resetBannerDedupe("conectar-google-err", "assertive");
    }
  }

  async function start() {
    const r = await ConectarBridge.status();
    if (r.ok) applyStatus(r.value);
    else error = r.error;
    draw();
  }

  draw();
  return { el, start };
}
