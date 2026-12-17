// A vista "fala" (spec docs/superpowers/specs/2026-12-12-lumen-proativo.md): o personagem à esquerda, o
// título, 1 a 3 linhas e até 3 botões. Mesmo cartão do lembrete de tarefa (task-island-*), com outra cor.
// O texto vem de core/falas.ts e entra como textContent (títulos de agenda e nomes são texto de fora).

import { clear, h, scrollableRegion } from "./dom";
import { washRGBA } from "../core/layout";
import { Falas } from "../core/bom-dia";
import { ROTULO_ACAO, type FalaAcao } from "../core/falas";
import { IlhaBridge } from "../core/ilha-info";
import type { ViewActions, ViewHost } from "./views";

export function buildFalaView(actions: ViewActions): ViewHost {
  // A fala nova ("Até amanhã!") entra pela mesma vista que já está aberta.
  const host = {
    alert: (view: "fala") => {
      actions.setView(view);
      return true;
    },
  };
  const titleEl = h("div", { class: "title one-line" });
  const linesEl = h("div", { class: "fala-lines" });
  const actionsEl = h("div", { class: "actions" });
  const body = scrollableRegion(
    h(
      "div",
      { class: "task-island-body fala-body" },
      titleEl,
      linesEl,
      actionsEl,
    ),
    "Aviso do Lumen",
  );
  const el = h(
    "div",
    { class: "view" },
    h(
      "div",
      { class: "card task-island-card", style: `--wash:${washRGBA("cyan")}` },
      body,
    ),
  );
  let shown = -1;

  function run(acao: FalaAcao) {
    const fala = Falas.current;
    if (acao === "depois") {
      Falas.registrarResultado("dispensou");
      return actions.collapse();
    }
    if (acao === "menosDisso") {
      Falas.menosDisso();
      return actions.collapse();
    }
    if (acao === "religar") {
      Falas.religar();
      return actions.collapse();
    }
    Falas.registrarResultado("clicou");
    if (acao === "verDia") return actions.openPainelAt("dia");
    if (acao === "abrirChat") return actions.setView("prompt");
    if (acao === "responder") return actions.openPainelAt("whatsapp");
    if (acao === "reconectar") {
      actions.openSettingsWindow(fala?.pagina);
      return actions.collapse();
    }
    if (acao === "verAgenda") return actions.setView("agenda");
    if (acao === "entrar" && fala?.link) void IlhaBridge.join(fala.link);
    // Adiar troca a fala por "Até amanhã!" (com Desfazer); a ilha continua aberta.
    if (acao === "adiarTudo") return void Falas.adiarTudo(host);
    if (acao === "desfazer") void Falas.desfazer();
    if (acao === "confirmarAcao") {
      void Falas.confirmarAcao().then((route) => {
        if (route === "kanban") actions.openPainelAt("whatsapp");
        else if (route === "tasks") actions.openPainelAt("dia");
        else actions.collapse();
      });
      return;
    }
    actions.collapse();
  }

  function sync() {
    const fala = Falas.current;
    // Redesenha só quando a fala muda: refazer os botões entre o aperto e o soltar perde o clique.
    if (shown === Falas.version) return;
    shown = Falas.version;
    clear(linesEl);
    clear(actionsEl);
    titleEl.textContent = fala?.title ?? "";
    // A checagem com instrução traz o texto do modelo, mais longo: até 3 linhas, quebrando.
    const cls =
      fala?.kind === "instrucao" ? "fala-line fala-line-longa" : "fala-line";
    for (const line of fala?.lines ?? [])
      linesEl.append(h("div", { class: cls, text: line, title: line }));
    (fala?.actions ?? []).forEach((acao, i) => {
      const label =
        acao === "confirmarAcao" && fala?.confirmLabel
          ? fala.confirmLabel
          : ROTULO_ACAO[acao];
      actionsEl.append(
        h("button", {
          type: "button",
          class: i === 0 ? "btn primary" : "btn secondary",
          text: label,
          onclick: () => run(acao),
        }),
      );
    });
  }

  return { el, sync };
}
