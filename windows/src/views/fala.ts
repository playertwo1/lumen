// A vista "fala" (spec docs/superpowers/specs/2026-12-12-lumen-proativo.md): o personagem à esquerda, o
// título, 1 a 3 linhas e até 3 botões. Mesmo cartão do lembrete de tarefa (task-island-*), com outra cor.
// O texto vem de core/falas.ts e entra como textContent (títulos de agenda e nomes são texto de fora).

import { preserveFocusAroundRedraw } from "./a11y";
import { clear, h, scrollableRegion } from "./dom";
import { washRGBA } from "../core/layout";
import { announce, liveBannerSlot } from "../core/live-region";
import { Falas } from "../core/bom-dia";
import { dispatchPreparedActionRoute } from "../core/esperando-voce";
import { isFalaSilenciavel, ROTULO_ACAO, type FalaAcao } from "../core/falas";
import { IlhaBridge } from "../core/ilha-info";
import { State } from "../core/state";
import { SNOOZE_PRESETS, snoozePresetDurationMs } from "../core/snooze";
import type { ViewActions, ViewHost } from "./views";

export function buildFalaView(actions: ViewActions): ViewHost {
  // A fala nova ("Até amanhã!") entra pela mesma vista que já está aberta.
  const host = {
    alert: (view: "fala") => {
      actions.setView(view);
      return true;
    },
  };
  const titleEl = h("h3", { class: "title one-line" });
  const linesEl = h("div", { class: "fala-lines" });
  const preparedListEl = h("div", { class: "fala-prepared-list" });
  preparedListEl.hidden = true;
  const errorSlot = liveBannerSlot({
    politeness: "assertive",
    class: "fala-line fala-line-longa fala-error",
    hideWhenEmpty: true,
  });
  const actionsEl = h("div", { class: "actions" });
  const snoozeEl = h("div", { class: "actions fala-snooze-presets" });
  snoozeEl.hidden = true;
  const body = scrollableRegion(
    h(
      "div",
      { class: "task-island-body fala-body" },
      titleEl,
      linesEl,
      preparedListEl,
      errorSlot.el,
      actionsEl,
      snoozeEl,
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
  let snoozeOpen = false;

  function renderSnoozePresets(restoreFocus: boolean) {
    preserveFocusAroundRedraw(
      body,
      () => {
        clear(snoozeEl);
        snoozeEl.hidden = !snoozeOpen;
        const depoisBtn = actionsEl.querySelector(
          '[data-focus-key="fala:depois"]',
        ) as HTMLButtonElement | null;
        if (depoisBtn) {
          depoisBtn.setAttribute(
            "aria-expanded",
            snoozeOpen ? "true" : "false",
          );
        }
        if (!snoozeOpen) {
          if (restoreFocus) depoisBtn?.focus();
          return;
        }
        let firstPreset: HTMLButtonElement | null = null;
        for (const preset of SNOOZE_PRESETS) {
          const btn = h("button", {
            type: "button",
            class: "btn secondary",
            "data-focus-key": `fala:depois:${preset.id}`,
            text: preset.label,
            onclick: () => {
              const now = new Date();
              const durationMs = snoozePresetDurationMs(preset.id, now);
              snoozeOpen = false;
              clear(snoozeEl);
              snoozeEl.hidden = true;
              Falas.adiarDepois(now, durationMs);
              actions.collapse();
            },
          }) as HTMLButtonElement;
          if (!firstPreset) firstPreset = btn;
          snoozeEl.append(btn);
        }
        firstPreset?.focus();
      },
      {
        fallback: () =>
          (actionsEl.querySelector(
            '[data-focus-key="fala:depois"]',
          ) as HTMLElement | null) ?? body,
      },
    );
  }

  snoozeEl.addEventListener("keydown", (e: KeyboardEvent) => {
    if (e.key === "Escape" && snoozeOpen) {
      e.preventDefault();
      e.stopPropagation();
      snoozeOpen = false;
      renderSnoozePresets(true);
    }
  });

  function run(acao: FalaAcao) {
    const fala = Falas.current;
    if (acao === "fechar") {
      return actions.collapse();
    }
    if (acao === "depois") {
      if (!fala || !isFalaSilenciavel(fala.kind)) {
        return actions.collapse();
      }
      snoozeOpen = !snoozeOpen;
      renderSnoozePresets(!snoozeOpen);
      return;
    }
    if (acao === "menosDisso") {
      Falas.menosDisso();
      return actions.collapse();
    }
    if (acao === "religar") {
      Falas.religar();
      return actions.collapse();
    }
    if (acao === "confirmarAcao") {
      if (confirming) return;
      const version = Falas.version;
      confirming = true;
      const confirmBtn = actionsEl.querySelector(
        '[data-focus-key="fala:confirmarAcao"]',
      ) as HTMLButtonElement | null;
      if (confirmBtn) {
        confirmBtn.disabled = true;
        confirmBtn.setAttribute("aria-busy", "true");
      }
      errorSlot.clear();
      errorSlot.el.title = "";
      void Falas.confirmarAcao().then((result) => {
        if (Falas.version !== version) return;
        confirming = false;
        if (!result.ok) {
          if (confirmBtn) {
            confirmBtn.disabled = false;
            confirmBtn.removeAttribute("aria-busy");
          }
          const msg =
            result.error?.trim() || "Não foi possível confirmar a ação agora.";
          errorSlot.el.title = msg;
          errorSlot.show(msg, { force: true });
          return;
        }
        Falas.registrarResultado("clicou");
        dispatchPreparedActionRoute(result.nextRoute, {
          kanban: () => actions.openPainelAt("whatsapp"),
          tasks: () => actions.openPainelAt("dia"),
          agenda: () => actions.setView("agenda"),
          vigia: () => {
            actions.openSettingsWindow("avisos");
            actions.collapse();
          },
          integrations: () => {
            actions.openSettingsWindow("integrations");
            actions.collapse();
          },
          fallback: () => actions.collapse(),
        });
      });
      return;
    }
    Falas.registrarResultado("clicou");
    if (acao === "verDia") return actions.openPainelAt("dia");
    if (acao === "abrirChat") return actions.setView("prompt");
    if (acao === "perguntarLumen") {
      if (fala?.preparedActionContext) {
        State.setPreparedActionContext(fala.preparedActionContext);
      }
      actions.setView("prompt");
      return;
    }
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
    actions.collapse();
  }

  let confirming = false;

  function runPreparedConfirm(
    actionId: string | undefined,
    confirmBtn: HTMLButtonElement | null,
  ) {
    if (confirming) return;
    const version = Falas.version;
    confirming = true;
    if (confirmBtn) {
      confirmBtn.disabled = true;
      confirmBtn.setAttribute("aria-busy", "true");
    }
    errorSlot.clear();
    errorSlot.el.title = "";
    void Falas.confirmarAcao(actionId).then((result) => {
      if (Falas.version !== version) return;
      confirming = false;
      if (!result.ok) {
        if (confirmBtn) {
          confirmBtn.disabled = false;
          confirmBtn.removeAttribute("aria-busy");
        }
        const msg =
          result.error?.trim() || "Não foi possível confirmar a ação agora.";
        errorSlot.el.title = msg;
        errorSlot.show(msg, { force: true });
        return;
      }
      Falas.registrarResultado("clicou");
      dispatchPreparedActionRoute(result.nextRoute, {
        kanban: () => actions.openPainelAt("whatsapp"),
        tasks: () => actions.openPainelAt("dia"),
        agenda: () => actions.setView("agenda"),
        vigia: () => {
          actions.openSettingsWindow("vigia");
          actions.collapse();
        },
        integrations: () => {
          actions.openSettingsWindow("integrations");
          actions.collapse();
        },
        fallback: () => actions.collapse(),
      });
    });
  }

  function runPreparedDismiss(
    actionId: string,
    dismissBtn: HTMLButtonElement | null,
  ) {
    if (confirming) return;
    const version = Falas.version;
    confirming = true;
    if (dismissBtn) {
      dismissBtn.disabled = true;
      dismissBtn.setAttribute("aria-busy", "true");
    }
    errorSlot.clear();
    errorSlot.el.title = "";
    void Falas.dispensarAcao(actionId).then((result) => {
      if (Falas.version !== version && result.ok) {
        confirming = false;
        sync();
        return;
      }
      confirming = false;
      if (!result.ok) {
        if (dismissBtn) {
          dismissBtn.disabled = false;
          dismissBtn.removeAttribute("aria-busy");
        }
        const msg =
          result.error?.trim() || "Não foi possível dispensar a ação agora.";
        errorSlot.el.title = msg;
        errorSlot.show(msg, { force: true });
      }
    });
  }

  function sync() {
    const fala = Falas.current;
    // Redesenha só quando a fala muda: refazer os botões entre o aperto e o soltar perde o clique.
    if (shown === Falas.version) return;
    shown = Falas.version;
    confirming = false;
    snoozeOpen = false;
    const active = document.activeElement as HTMLElement | null;
    const activeInside = Boolean(
      active && active !== body && body.contains(active),
    );
    const prevKey = activeInside
      ? active?.getAttribute("data-focus-key")
      : null;
    preserveFocusAroundRedraw(
      body,
      () => {
        clear(linesEl);
        clear(preparedListEl);
        preparedListEl.hidden = true;
        clear(actionsEl);
        errorSlot.clear();
        errorSlot.el.title = "";
        clear(snoozeEl);
        snoozeEl.hidden = true;
        titleEl.textContent = fala?.title ?? "";
        // A checagem com instrução traz o texto do modelo, mais longo: até 3 linhas, quebrando.
        const cls =
          fala?.kind === "instrucao"
            ? "fala-line fala-line-longa"
            : "fala-line";
        for (const line of fala?.lines ?? [])
          linesEl.append(h("div", { class: cls, text: line, title: line }));
        const multiPrepared =
          fala?.preparedActions && fala.preparedActions.length > 1
            ? fala.preparedActions
            : [];
        if (multiPrepared.length > 1) {
          preparedListEl.hidden = false;
          multiPrepared.forEach((item, idx) => {
            const label =
              item.title?.trim() ||
              item.actionLabel?.trim() ||
              `Ação ${idx + 1}`;
            const confirmText =
              item.actionLabel?.trim() || ROTULO_ACAO.confirmarAcao;
            const confirmBtn = h("button", {
              type: "button",
              class: idx === 0 ? "btn primary" : "btn secondary",
              "data-focus-key": `fala:prepared:confirm:${item.id}`,
              text: confirmText,
            }) as HTMLButtonElement;
            confirmBtn.onclick = () => runPreparedConfirm(item.id, confirmBtn);
            const dismissBtn = h("button", {
              type: "button",
              class: "btn secondary",
              "data-focus-key": `fala:prepared:dismiss:${item.id}`,
              text: "Dispensar",
            }) as HTMLButtonElement;
            dismissBtn.onclick = () => runPreparedDismiss(item.id, dismissBtn);
            preparedListEl.append(
              h(
                "div",
                { class: "fala-prepared-row", "data-action-id": item.id },
                h("span", {
                  class: "fala-line fala-prepared-title",
                  text: label,
                  title: label,
                }),
                h("div", { class: "actions" }, confirmBtn, dismissBtn),
              ),
            );
          });
        }
        let firstBtn: HTMLButtonElement | null = null;
        let sameKeyBtn: HTMLButtonElement | null = null;
        const visibleActions =
          multiPrepared.length > 1
            ? (fala?.actions ?? []).filter((a) => a !== "confirmarAcao")
            : (fala?.actions ?? []);
        visibleActions.forEach((acao, i) => {
          const label =
            acao === "confirmarAcao" && fala?.confirmLabel
              ? fala.confirmLabel
              : ROTULO_ACAO[acao];
          const focusKey = `fala:${acao}`;
          const canSnooze =
            acao === "depois" && Boolean(fala && isFalaSilenciavel(fala.kind));
          const button = h("button", {
            type: "button",
            class:
              multiPrepared.length <= 1 && i === 0
                ? "btn primary"
                : "btn secondary",
            "data-focus-key": focusKey,
            ...(canSnooze ? { "aria-expanded": "false" } : {}),
            text: label,
            onclick: () => run(acao),
          });
          if (i === 0) firstBtn = button;
          if (prevKey && focusKey === prevKey) sameKeyBtn = button;
          actionsEl.append(button);
        });
        // Quando o cartão troca de ações no lugar (ex.: Adiar tudo -> Desfazer), leva o foco
        // para o primeiro botão de substituição em vez de depender do índice anterior.
        if (activeInside && !sameKeyBtn) {
          (firstBtn as HTMLButtonElement | null)?.focus();
        }
      },
      {
        fallback: () =>
          (actionsEl.firstElementChild as HTMLElement | null) ?? body,
      },
    );
    if (fala) {
      const msg = [fala.title, ...(fala.lines ?? [])]
        .map((s) => s.trim())
        .filter(Boolean)
        .join(". ");
      if (msg) announce(msg, { politeness: "polite" });
    }
  }

  return { el, sync };
}
