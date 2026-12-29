// Página "Rotinas" do Hub (J9.5, J9.6): listas ordenadas de chamadas de ferramentas que o dono vê por
// inteiro antes de aprovar. O Lumen só propõe (cartão); salvar, aprovar, editar (que pede nova
// aprovação), apagar e rodar são cliques daqui. Vazio por padrão. Sem timer: a página lê quando
// abre e quando o Rust avisa que mudou. Texto de ferramenta e argumento entra como texto.

import {
  alertBanner,
  liveBannerSlot,
  resetBannerDedupe,
} from "../../core/live-region";
import {
  createModalHost,
  getFocusable,
  preserveFocusAroundRedraw,
  redrawPreservingFocus,
} from "../../views/a11y";
import { clear, h, scrollableRegion } from "../../views/dom";
import type { AskResult } from "../../core/ask";
import { onEvent } from "../../core/bridge";
import {
  MissoesBridge,
  confirmacaoPassoValida,
  normalizarConfirmacaoProativo,
  respostaProativoValida,
  riscoPassoLabel,
  type ConfirmacaoPassoEvento,
  type ConfirmacaoPassoNormalizada,
  type DecisaoProativo,
  type FichaMissao,
  type RespostaProativo,
} from "../../core/missoes";
import {
  RotinasBridge,
  argumentosTexto,
  estadoLabel,
  horarioLabel,
  riscoLabel,
  ultimaLabel,
  type PassoView,
  type PropostaView,
  type RotinaView,
  type RotinasResult,
  type RotinasView,
} from "../../core/rotinas";
import { kindLabel } from "../../core/vigia";
import { userErrorText } from "../../core/user-error";
import {
  DIAS_CURTOS,
  alternarDia,
  aplicarModelo,
  argumentosIniciais,
  camposVisiveis,
  descricaoFerramenta,
  detalhesPasso,
  escolherQuando,
  ferramentasDisponiveis,
  iconeFerramenta,
  lerNumeros,
  modelosDisponiveis,
  montarEntrada,
  moverPasso,
  nomeFerramenta,
  previa,
  rascunhoDe,
  rascunhoDeFrase,
  rascunhoVazio,
  removerPasso,
  resumoPasso,
  seloRisco,
  valorInicial,
  validarRascunhoDetalhado,
  type Campo,
  type ErroRascunhoCampo,
  type Quando,
  type Rascunho,
} from "../../core/rotinas-construtor";
import { t } from "../../i18n/runtime";
import type { HubContext } from "../shell";
import { missoesSecao } from "./missoes";
import { propostasSecao } from "./propostas";
import {
  createDraftDiscardConfirm,
  createDraftRecoveryStrip,
  hubDrafts,
} from "../drafts";
import {
  anchor,
  assistantCard,
  button,
  cardHeading,
  contextualButton,
  createInlineConfirmScope,
  createInlineEditorScope,
  emptyState,
  errorState,
  icon,
  loadingState,
  sectionHeading,
  sectionNoticeSlot,
  segmented,
  select,
  toggle,
} from "../ui";

const ROTINAS_BUILDER_DRAFT_KEY = "rotinas.builder";

function isValidRascunho(value: unknown): value is Rascunho {
  if (!value || typeof value !== "object") return false;
  const v = value as Partial<Rascunho>;
  return (
    (v.id === null || typeof v.id === "string") &&
    typeof v.nome === "string" &&
    typeof v.quando === "string" &&
    typeof v.hora === "string" &&
    Array.isArray(v.dias) &&
    typeof v.data === "string" &&
    typeof v.ate === "string" &&
    typeof v.vigia === "string" &&
    Array.isArray(v.passos)
  );
}

export async function rotinasPage(page: HTMLElement, ctx: HubContext) {
  const pageHero = ctx.hero(
    "rotinas",
    t("Routines"),
    t(
      "Ordered lists of tools you approve whole. Lumen only proposes; a routine runs only after your approval, and a high-risk step still asks for a click every time.",
    ),
    [],
    true,
  );
  page.append(pageHero);
  const message = liveBannerSlot({
    class: "hub-note ac-error",
    politeness: "assertive",
  });
  const report = liveBannerSlot({ class: "hub-note" });
  const composerBox = h("div", { class: "rotinas-composer-slot" });
  const undoBox = liveBannerSlot({
    class: "rotinas-undo-slot",
    politeness: "polite",
    hideWhenEmpty: true,
  });
  const stateBox = h("div", { class: "hub-state-slot" });
  const confirmacaoBox = anchor(
    "rotinas.confirmacoes",
    h("div", { class: "av-list" }),
  );
  const listBox = anchor("rotinas.list", h("div", { class: "av-list" }));
  const confirmacoesPendentes: ConfirmacaoPassoNormalizada[] = [];
  const confirmacoesEmEnvio = new Set<string>();
  const confirmacoesVerificando = new Set<string>();
  const confirmacoesMensagens = new Map<string, string>();
  const confirmacoesStatusDiscreto = new Map<string, string>();
  let missoesCarregadas = false;
  let syncConfirmacoesComMissoes:
    | ((fichasAtualizadas: readonly FichaMissao[]) => void)
    | null = null;
  const missoes = missoesSecao(() => !left, {
    onChange: (fichasAtualizadas) => {
      missoesCarregadas = true;
      syncConfirmacoesComMissoes?.(fichasAtualizadas);
    },
  });
  let rotinasLoadError: string | null = null;
  let rotinasInvalidPayload = false;
  let propostasLoadError: string | null = null;
  const propostas = propostasSecao(() => !left, {
    renderRotinaProposal: proposalCard,
    onLoadState: (state) => {
      propostasLoadError = state.ok ? null : state.error;
      syncUnifiedLoadError();
    },
  });
  const workspace = h("div", { class: "rotinas-workspace" });
  const mainCol = h(
    "div",
    { class: "rotinas-main" },
    message.el,
    report.el,
    confirmacaoBox,
    composerBox,
    undoBox.el,
    stateBox,
    propostas.el,
    listBox,
    missoes.el,
  );
  const inspectorBackdrop = h("div", {
    class: "rotinas-inspector-backdrop",
    "aria-hidden": "true",
  });
  inspectorBackdrop.hidden = true;
  const inspectorBox = h("aside", {
    class: "rotinas-inspector",
    role: "region",
    "aria-label": t("Routine inspector"),
  });
  inspectorBox.hidden = true;
  workspace.append(mainCol, inspectorBackdrop, inspectorBox);
  page.append(workspace);

  let view: RotinasView | null = null;
  let left = false;
  let restoredChecked = false;
  let composerMounted = false;
  let lastSaved: { id: string; nome: string } | null = null;
  let flushBuilderDraft: (() => void) | null = null;
  let editingRoutineId: string | null = null;
  let activeCancelRequest: (() => void) | null = null;
  let activeEscapeHandler: (() => void) | null = null;
  let activeInitialFocus: (() => HTMLElement | null) | null = null;
  const deleteConfirm = createInlineConfirmScope();
  const builderScope = createInlineEditorScope();
  const runningIds = new Set<string>();
  const pendingProposalIds = new Set<string>();
  const pendingRoutineIds = new Set<string>();
  let savingBuilder = false;

  const setButtonBusy = (
    btn: HTMLButtonElement | null,
    disabled: boolean,
    busy: boolean,
  ) => {
    if (!btn) return;
    btn.disabled = disabled;
    if (busy) {
      btn.setAttribute("aria-disabled", "true");
      btn.setAttribute("aria-busy", "true");
    } else {
      btn.removeAttribute("aria-disabled");
      btn.removeAttribute("aria-busy");
    }
  };

  const findButtonByFocusKey = (
    container: HTMLElement,
    focusKey: string,
  ): HTMLButtonElement | null =>
    container.querySelector(
      `[data-focus-key="${focusKey}"]`,
    ) as HTMLButtonElement | null;

  const syncProposalButtons = (
    id: string,
    fallbackApprove: HTMLButtonElement | null,
    fallbackDiscard: HTMLButtonElement | null,
  ) => {
    const busy = pendingProposalIds.has(id);
    const approve =
      findButtonByFocusKey(propostas.el, `rotina-proposta-${id}-approve`) ??
      fallbackApprove;
    const discard =
      findButtonByFocusKey(propostas.el, `rotina-proposta-${id}-discard`) ??
      fallbackDiscard;
    setButtonBusy(approve, busy, busy);
    setButtonBusy(discard, busy, busy);
  };

  const syncRoutineActionButtons = (
    id: string,
    fallbackApprove: HTMLButtonElement | null,
    fallbackDelete: HTMLButtonElement | null,
  ) => {
    const busy = pendingRoutineIds.has(id);
    const approve =
      findButtonByFocusKey(listBox, `rotina-${id}-approve`) ?? fallbackApprove;
    const del =
      findButtonByFocusKey(listBox, `rotina-${id}-delete`) ?? fallbackDelete;
    setButtonBusy(approve, busy, busy);
    setButtonBusy(del, busy, busy);
  };

  const getInertTargets = (): HTMLElement[] => {
    const targets: HTMLElement[] = [mainCol, pageHero];
    let current: HTMLElement | null = page;
    while (current?.parentElement) {
      const parent: HTMLElement = current.parentElement;
      for (const child of Array.from(parent.children)) {
        if (child !== current && !child.hasAttribute("data-live-region")) {
          targets.push(child as HTMLElement);
        }
      }
      if (typeof document !== "undefined" && parent === document.body) break;
      current = parent;
    }
    return targets;
  };

  const inspectorModalHost = createModalHost({
    container: inspectorBox,
    role: "dialog",
    label: t("Routine inspector"),
    semanticsWhileActive: true,
    getInertTargets,
    onEscape: () => activeEscapeHandler?.(),
  });

  const narrowQuery =
    typeof window !== "undefined" && typeof window.matchMedia === "function"
      ? window.matchMedia("(max-width: 980px)")
      : null;
  let isNarrow = Boolean(narrowQuery?.matches);

  const isInsideInspector = (el: HTMLElement | null): boolean =>
    Boolean(el && inspectorBox.contains(el));

  function syncInspectorModal(focusField: boolean) {
    const open = !inspectorBox.hidden && Boolean(activeCancelRequest);
    const firstField = open ? (activeInitialFocus?.() ?? null) : null;

    if (open && isNarrow) {
      if (!inspectorModalHost.isActive()) {
        const activeEl =
          typeof document !== "undefined"
            ? (document.activeElement as HTMLElement | null)
            : null;
        const initialFocus = focusField
          ? firstField
          : isInsideInspector(activeEl)
            ? activeEl
            : firstField;
        inspectorModalHost.activate({ initialFocus });
      } else if (focusField) {
        firstField?.focus();
      }
      return;
    }

    if (inspectorModalHost.isActive()) {
      inspectorModalHost.deactivate({ restoreFocus: false });
    }
    if (open && focusField) {
      firstField?.focus();
    }
  }

  const onNarrowChange = (e: MediaQueryListEvent) => {
    isNarrow = Boolean(e.matches);
    syncInspectorModal(false);
  };
  narrowQuery?.addEventListener?.("change", onNarrowChange);

  inspectorBackdrop.addEventListener("click", () => {
    activeCancelRequest?.();
  });

  function syncEditingCard() {
    for (const card of listBox.querySelectorAll("[data-routine-id]")) {
      const id = card.getAttribute("data-routine-id");
      const isEditing = editingRoutineId !== null && id === editingRoutineId;
      card.classList.toggle("is-editing", isEditing);
      if (isEditing) {
        card.setAttribute("aria-current", "true");
      } else {
        card.removeAttribute("aria-current");
      }
      const editBtn = id
        ? (card.querySelector(
            `[data-focus-key="rotina-${id}-edit"]`,
          ) as HTMLElement | null)
        : null;
      editBtn?.setAttribute("aria-expanded", String(isEditing));
    }
  }

  function clearUndoBar() {
    lastSaved = null;
    preserveFocusAroundRedraw(
      undoBox.el,
      () => {
        undoBox.clear();
      },
      {
        fallback: () => getFocusable(listBox)[0] ?? null,
      },
    );
  }

  function showUndoBar(saved: { id: string; nome: string }) {
    lastSaved = saved;
    preserveFocusAroundRedraw(
      undoBox.el,
      () => {
        const undoBtn = button(
          "Desfazer",
          () => {
            undoBtn.disabled = true;
            void RotinasBridge.remove(saved.id).then((res) => {
              if (left) return;
              if (!res.ok) {
                undoBtn.disabled = false;
                message.show(res.error, { force: true });
                return;
              }
              clearUndoBar();
              show(res);
            });
          },
          "",
          true,
        ) as HTMLButtonElement;
        undoBtn.setAttribute("data-focus-key", "rotina-undo");
        undoBox.show(`Rotina “${saved.nome}” salva (aguardando aprovação).`, {
          class: "rotinas-undo-slot av-card rotinas-undo-bar",
          children: [undoBtn],
          force: true,
        });
      },
      { fallback: () => getFocusable(listBox)[0] ?? null },
    );
  }

  function syncComposer() {
    if (!view?.cerebroDisponivel) {
      if (composerMounted) {
        composerMounted = false;
        redrawPreservingFocus(composerBox, () => {}, {
          fallback: () => getFocusable(listBox)[0] ?? null,
        });
      }
      return;
    }
    if (composerMounted) return;
    composerMounted = true;
    let reading = false;
    const status = liveBannerSlot({
      class: "hub-note rotinas-composer-status",
    });
    const input = h("textarea", {
      rows: 2,
      maxLength: 1600,
      class: "hub-input rotinas-composer-input",
      "aria-label": "Criar rotina por frase ou responsabilidade",
      "data-focus-key": "rotina-composer-input",
      placeholder:
        "Toda segunda às 9h, ajustar volume para 30% — ou cole: O que deve continuar verdade / Fontes / O que merece aviso / O que não fazer",
    }) as HTMLTextAreaElement;
    const readBtn = button(
      "Ler rotina",
      () => void readSentence(),
      "primary",
      true,
    ) as HTMLButtonElement;

    const setStatus = (
      text: string,
      tone: "neutral" | "ready" | "error",
      politeness: "polite" | "assertive" = "polite",
    ) => {
      status.el.classList.toggle("rotinas-composer-ready", tone === "ready");
      status.el.classList.toggle("ac-error", tone === "error");
      status.show(text, { politeness, force: true });
    };

    const readSentence = async () => {
      if (reading || left) return;
      const frase = input.value.trim();
      if (!frase) {
        setStatus(
          "Escreva o que a rotina deve fazer e quando ela deve rodar.",
          "neutral",
        );
        return;
      }
      reading = true;
      readBtn.disabled = true;
      setStatus("Lendo a frase…", "neutral");
      const res = await RotinasBridge.readSentence(frase);
      if (left) return;
      reading = false;
      readBtn.disabled = false;
      if (!res.ok) {
        setStatus(res.error, "error", "assertive");
        return;
      }
      const outcome = res.value;
      switch (outcome.kind) {
        case "ready":
          setStatus("Pronta para revisar · nada foi salvo ainda", "ready");
          desenharConstrutor(
            rascunhoDeFrase(outcome.rascunho),
            false,
            "rotina-composer-input",
            "Revisar rotina antes de salvar",
          );
          break;
        case "needsMore":
          setStatus(outcome.mensagem, "neutral");
          break;
        case "refused":
          setStatus(outcome.motivo, "error", "assertive");
          break;
        case "notRoutine":
          setStatus(outcome.mensagem, "neutral");
          break;
      }
    };

    input.addEventListener("keydown", (e) => {
      if (e.key === "Enter" && !e.shiftKey) {
        e.preventDefault();
        void readSentence();
      }
    });

    composerBox.append(
      h(
        "section",
        { class: "av-card rotinas-composer" },
        sectionHeading("Criar rotina por frase", "av-title"),
        h("div", { class: "rotinas-composer-row" }, input, readBtn),
        status.el,
      ),
    );
  }

  function sectionAlertText(root: HTMLElement): string {
    const alert =
      root.querySelector(".ac-error") ?? root.querySelector('[role="alert"]');
    return alert?.textContent?.trim() ?? "";
  }

  function isSameLoadCause(sectionErr: string): boolean {
    if (!sectionErr || !rotinasLoadError) return false;
    if (sectionErr === rotinasLoadError) return true;
    const genericRotinas = rotinasInvalidPayload;
    const genericSection =
      sectionErr === t("Could not load routine proposals right now.") ||
      sectionErr === t("Could not load your missions right now.");
    return genericRotinas && genericSection;
  }

  function syncUnifiedLoadError() {
    if (left) return;
    if (view || rotinasLoadError === null) {
      propostas.el.hidden = false;
      missoes.el.hidden = false;
      return;
    }
    const propEmpty = propostas.el.querySelectorAll(".av-card").length === 0;
    const propErr = propostasLoadError ?? sectionAlertText(propostas.el);
    propostas.el.hidden = propEmpty && isSameLoadCause(propErr);

    const missEmpty =
      missoes.el.querySelectorAll('[data-kind="missao"]').length === 0;
    const missErr = sectionAlertText(missoes.el);
    missoes.el.hidden = missEmpty && isSameLoadCause(missErr);
  }

  function show(result: RotinasResult<RotinasView>) {
    if (left) return;
    message.clear();
    const valid =
      result.ok &&
      result.value != null &&
      Array.isArray(result.value.rotinas) &&
      Array.isArray(result.value.propostas);
    if (!valid) {
      if (!view) {
        rotinasInvalidPayload = result.ok;
        rotinasLoadError = result.ok
          ? t("Could not load routines")
          : result.error;
        activeCancelRequest = null;
        activeEscapeHandler = null;
        activeInitialFocus = null;
        editingRoutineId = null;
        inspectorModalHost.deactivate({ restoreFocus: false });
        builderScope.close(false);
        propostas.setRotinaProposals([]);
        // focus-guard: allow (initial load error state)
        clear(listBox);
        // focus-guard: allow (initial load error state)
        clear(inspectorBox);
        inspectorBox.hidden = true;
        inspectorBackdrop.hidden = true;
        workspace.classList.remove("has-inspector");
        // focus-guard: allow (non-interactive status slot)
        clear(stateBox);
        const detail =
          !result.ok && result.error
            ? result.error
            : t(
                "Could not load your routines right now. Try again in a moment.",
              );
        stateBox.append(
          errorState(
            t("Could not load routines"),
            detail,
            () => Promise.all([reload(), missoes.reload(), propostas.reload()]),
            t("Retry"),
          ),
        );
        syncUnifiedLoadError();
      } else {
        message.show(result.ok ? t("Could not load routines") : result.error, {
          force: true,
        });
      }
      return;
    }
    rotinasLoadError = null;
    rotinasInvalidPayload = false;
    // focus-guard: allow (non-interactive status slot)
    clear(stateBox);
    view = result.value;
    syncUnifiedLoadError();
    draw();
    if (!restoredChecked) {
      restoredChecked = true;
      const saved = hubDrafts.load<unknown>(ROTINAS_BUILDER_DRAFT_KEY);
      if (isValidRascunho(saved)) {
        if (saved.id && !view.rotinas.some((r) => r.id === saved.id)) {
          hubDrafts.clear(ROTINAS_BUILDER_DRAFT_KEY);
        } else {
          desenharConstrutor(saved, true);
        }
      }
    }
  }

  function stepsList(passos: PassoView[]): HTMLElement {
    const list = h("ol", { class: "av-context" });
    for (const p of passos) {
      const textoPrevia = p.previa ?? null;
      const linhas = textoPrevia === null ? detalhesPasso(p) : [];
      list.append(
        h(
          "li",
          {},
          h("h4", {
            class: "hub-sub-heading av-step-title",
            text: `${nomeFerramenta(p.ferramenta)}: ${resumoPasso(p)}`,
          }),
          h("div", {
            class: "hub-note",
            text: `${riscoLabel(p.risco)} · ${p.descricao}`,
          }),
          textoPrevia !== null
            ? h("div", { class: "av-quote", text: textoPrevia })
            : linhas.length > 0
              ? h(
                  "div",
                  { class: "av-quote" },
                  ...linhas.map((linha) => h("div", { text: linha })),
                )
              : null,
        ),
      );
    }
    return list;
  }

  /** O "Avançado": o JSON de todos os passos, só para ler. */
  function avancado(passos: PassoView[]): HTMLElement {
    return h(
      "details",
      { class: "hub-note" },
      h("summary", { text: "Avançado" }),
      h("pre", {
        class: "av-quote",
        text: passos
          .map((p) => `${p.ferramenta} ${argumentosTexto(p.argumentos)}`)
          .join("\n"),
      }),
    );
  }

  function quandoDe(r: RotinaView): string {
    const vigiaNome = (id: string) => {
      const v = view?.vigias.find((x) => x.id === id);
      return v
        ? v.target
          ? `${kindLabel(v.kind)}: ${v.target}`
          : kindLabel(v.kind)
        : "que não existe mais";
    };
    const partes: string[] = [];
    if (r.horario) partes.push(horarioLabel(r.horario));
    if (r.vigia) partes.push(`Quando o vigia “${vigiaNome(r.vigia)}” avisar`);
    return partes.length ? partes.join(" · ") : "Só quando você pedir";
  }

  function proposalCard(p: PropostaView): HTMLElement {
    const actions = h("div", { class: "av-actions" });
    const isPending = pendingProposalIds.has(p.id);
    let approveBtn: HTMLButtonElement | null = null;
    let discardBtn: HTMLButtonElement | null = null;
    if (!p.erro) {
      approveBtn = contextualButton(
        t("Approve and save"),
        p.nome,
        () => {
          if (left || pendingProposalIds.has(p.id)) return;
          pendingProposalIds.add(p.id);
          setButtonBusy(approveBtn, true, true);
          setButtonBusy(discardBtn, true, false);
          void (async () => {
            try {
              const res = await RotinasBridge.approveProposal(p.id);
              pendingProposalIds.delete(p.id);
              if (left) return;
              show(res);
            } catch (err) {
              if (left) return;
              message.show(
                userErrorText(err, "Não foi possível aprovar a proposta."),
                { force: true },
              );
            } finally {
              pendingProposalIds.delete(p.id);
              if (!left) {
                syncProposalButtons(p.id, approveBtn, discardBtn);
              }
            }
          })();
        },
        "primary",
        true,
      );
      approveBtn.setAttribute(
        "data-focus-key",
        `rotina-proposta-${p.id}-approve`,
      );
      setButtonBusy(approveBtn, isPending, isPending);
      actions.append(approveBtn);
    }
    discardBtn = contextualButton(
      t("Discard"),
      p.nome,
      () => {
        if (left || pendingProposalIds.has(p.id)) return;
        pendingProposalIds.add(p.id);
        setButtonBusy(discardBtn, true, true);
        setButtonBusy(approveBtn, true, false);
        void (async () => {
          try {
            const res = await RotinasBridge.dismissProposal(p.id);
            pendingProposalIds.delete(p.id);
            if (left) return;
            show(res);
          } catch (err) {
            if (left) return;
            message.show(
              userErrorText(err, "Não foi possível descartar a proposta."),
              { force: true },
            );
          } finally {
            pendingProposalIds.delete(p.id);
            if (!left) {
              syncProposalButtons(p.id, approveBtn, discardBtn);
            }
          }
        })();
      },
      "",
      true,
    );
    discardBtn.setAttribute(
      "data-focus-key",
      `rotina-proposta-${p.id}-discard`,
    );
    setButtonBusy(discardBtn, isPending, isPending);
    actions.append(discardBtn);
    const { el: card, heading } = assistantCard(
      t("Lumen proposes the routine {name}", { name: p.nome }),
      {
        className: "av-card",
        headingClassName: "av-title",
        attrs: { "data-kind": "suggestion" },
      },
    );
    card.append(
      heading,
      h("div", {
        class: "hub-note",
        text: t("Nothing was saved or run. Check every step before approving."),
      }),
    );
    if (p.horario)
      card.append(
        h("div", { class: "hub-note", text: horarioLabel(p.horario) }),
      );
    const propErrKey = `rotina-proposta-erro:${p.id}`;
    if (p.erro) {
      card.append(
        alertBanner({
          class: "hub-note ac-error",
          dedupeKey: propErrKey,
          text: p.erro,
        }),
      );
    } else {
      resetBannerDedupe(propErrKey, "assertive");
    }
    card.append(stepsList(p.passos), actions);
    return card;
  }

  function routineCard(r: RotinaView): HTMLElement {
    const actions = h("div", { class: "av-actions" });
    const isPending = pendingRoutineIds.has(r.id);
    let approveBtn: HTMLButtonElement | null = null;
    let deleteBtn: HTMLButtonElement | null = null;
    if (!r.aprovada && !r.erro) {
      approveBtn = contextualButton(
        t("Approve"),
        r.nome,
        () => {
          if (left || pendingRoutineIds.has(r.id)) return;
          pendingRoutineIds.add(r.id);
          setButtonBusy(approveBtn, true, true);
          setButtonBusy(deleteBtn, true, false);
          void (async () => {
            try {
              const res = await RotinasBridge.approve(r.id, r.impressao);
              pendingRoutineIds.delete(r.id);
              if (left) return;
              show(res);
            } catch (err) {
              if (left) return;
              message.show(
                userErrorText(err, "Não foi possível aprovar a rotina."),
                { force: true },
              );
            } finally {
              pendingRoutineIds.delete(r.id);
              if (!left) {
                syncRoutineActionButtons(r.id, approveBtn, deleteBtn);
              }
            }
          })();
        },
        "primary",
        true,
      );
      approveBtn.setAttribute("data-focus-key", `rotina-${r.id}-approve`);
      setButtonBusy(approveBtn, isPending, isPending);
      actions.append(approveBtn);
    }
    if (r.aprovada && !r.erro) {
      const runBtn = contextualButton(
        t("Run"),
        r.nome,
        () => {
          if (left || runningIds.has(r.id)) return;
          runningIds.add(r.id);
          setButtonBusy(runBtn, true, true);
          report.show(t("Running the routine…"), {
            politeness: "polite",
            force: true,
          });
          void (async () => {
            try {
              const res = await RotinasBridge.run(r.id);
              if (left) return;
              report.show(res.ok ? res.value : res.error, {
                politeness: res.ok ? "polite" : "assertive",
                force: true,
              });
            } catch (err) {
              if (left) return;
              report.show(
                userErrorText(err, "Não foi possível rodar a rotina."),
                {
                  politeness: "assertive",
                  force: true,
                },
              );
            } finally {
              runningIds.delete(r.id);
              if (!left) {
                const currentRunBtn =
                  findButtonByFocusKey(listBox, `rotina-${r.id}-run`) ?? runBtn;
                setButtonBusy(currentRunBtn, false, false);
              }
            }
          })();
        },
        "primary",
        true,
      );
      runBtn.setAttribute("data-focus-key", `rotina-${r.id}-run`);
      if (runningIds.has(r.id)) {
        setButtonBusy(runBtn, true, true);
      }
      const missaoBtn = contextualButton(
        "Acompanhar como missão",
        r.nome,
        () => {
          if (left || pendingRoutineIds.has(r.id)) return;
          setButtonBusy(missaoBtn, true, true);
          void MissoesBridge.deRotina(r.id, r.impressao).then((res) => {
            if (left) return;
            setButtonBusy(missaoBtn, false, false);
            report.show(
              res.ok
                ? "Missão criada. Aprove na seção Missões para começar."
                : res.error,
              { politeness: res.ok ? "polite" : "assertive", force: true },
            );
            if (res.ok) void missoes.reload();
          });
        },
        "",
        true,
      );
      missaoBtn.setAttribute("data-focus-key", `rotina-${r.id}-missao`);
      actions.append(runBtn, missaoBtn);
    }
    const confirmSlot = h("div", { class: "hub-confirm-slot" });
    deleteBtn = contextualButton(
      t("Delete"),
      r.nome,
      () => {
        if (left || pendingRoutineIds.has(r.id) || !deleteBtn) return;
        const triggerBtn = deleteBtn;
        deleteConfirm.open({
          message: t("Delete routine “{name}”? This cannot be undone.", {
            name: r.nome,
          }),
          trigger: triggerBtn,
          host: confirmSlot,
          onConfirm: () => {
            if (left || pendingRoutineIds.has(r.id)) return;
            pendingRoutineIds.add(r.id);
            setButtonBusy(deleteBtn, true, true);
            setButtonBusy(approveBtn, true, false);
            void (async () => {
              try {
                const res = await RotinasBridge.remove(r.id);
                pendingRoutineIds.delete(r.id);
                if (left) return;
                show(res);
              } catch (err) {
                if (left) return;
                message.show(
                  userErrorText(err, "Não foi possível apagar a rotina."),
                  { force: true },
                );
              } finally {
                pendingRoutineIds.delete(r.id);
                if (!left) {
                  syncRoutineActionButtons(r.id, approveBtn, deleteBtn);
                }
              }
            })();
          },
        });
      },
      "danger",
      true,
    );
    deleteBtn.setAttribute("data-focus-key", `rotina-${r.id}-delete`);
    setButtonBusy(deleteBtn, isPending, isPending);
    const isEditing = editingRoutineId !== null && r.id === editingRoutineId;
    const editBtn = contextualButton(
      t("Edit"),
      r.nome,
      () => drawForm(r, undefined, `rotina-${r.id}-edit`),
      "",
      true,
    );
    editBtn.setAttribute("data-focus-key", `rotina-${r.id}-edit`);
    editBtn.setAttribute("aria-expanded", String(isEditing));
    actions.append(editBtn, deleteBtn);
    const { el: card, heading } = assistantCard(r.nome, {
      className: isEditing ? "av-card is-editing" : "av-card",
      headingClassName: "av-title",
      attrs: {
        "data-state": r.aprovada ? "approved" : "pending",
        "data-routine-id": r.id,
        ...(isEditing ? { "aria-current": "true" } : {}),
      },
    });
    card.append(
      heading,
      h("div", { class: "hub-note", text: estadoLabel(r) }),
      h("div", { class: "hub-note", text: quandoDe(r) }),
    );
    const routineErrKey = `rotina-erro:${r.id}`;
    if (r.erro) {
      card.append(
        alertBanner({
          class: "hub-note ac-error",
          dedupeKey: routineErrKey,
          text: r.erro,
        }),
      );
    } else {
      resetBannerDedupe(routineErrKey, "assertive");
    }
    if (r.ultima)
      card.append(
        h("div", {
          class: "hub-note",
          text: ultimaLabel(r.ultima),
        }),
      );
    if (r.aprovada) {
      card.append(
        h("div", {
          class: "hub-note",
          text: r.passos.map(resumoPasso).join(", "),
        }),
      );
    } else {
      // Antes de aprovar, o dono vê todos os passos, com o risco e os argumentos exatos.
      card.append(stepsList(r.passos));
    }
    card.append(avancado(r.passos), actions, confirmSlot);
    return card;
  }

  function drawForm(
    r: RotinaView | null,
    inicial?: Rascunho,
    triggerFocusKey?: string,
  ) {
    if (!view || savingBuilder) return;
    desenharConstrutor(
      inicial ?? (r ? rascunhoDe(r) : rascunhoVazio()),
      false,
      triggerFocusKey,
    );
  }

  /** O construtor: o rascunho é a fonte; digitar só o muda, e o que muda a forma da tela redesenha. */
  function desenharConstrutor(
    inicial: Rascunho,
    restored = false,
    triggerFocusKey?: string,
    headingText?: string,
  ) {
    activeCancelRequest = null;
    activeEscapeHandler = null;
    activeInitialFocus = null;
    inspectorModalHost.deactivate({ restoreFocus: false });
    builderScope.close(false);
    // focus-guard: allow (inline editor mount focuses first field via builderScope)
    clear(inspectorBox);
    if (!view) return;
    const v = view;
    let draft = inicial;
    let picking = false;
    let saving = false;
    let saveBtn: HTMLButtonElement | null = null;
    let showRestoredBanner = restored;
    let confirmingDiscard = false;
    const syncSaveButton = () => {
      setButtonBusy(saveBtn, saving, saving);
    };
    editingRoutineId = inicial.id;
    workspace.classList.add("has-inspector");
    inspectorBox.hidden = false;
    inspectorBackdrop.hidden = false;
    syncEditingCard();
    let focusDiscardConfirm = false;
    const existingRoutine = inicial.id
      ? (v.rotinas.find((r) => r.id === inicial.id) ?? null)
      : null;
    const baselineJson = JSON.stringify(
      existingRoutine ? rascunhoDe(existingRoutine) : rascunhoVazio(),
    );
    const isDirty = () => JSON.stringify(draft) !== baselineJson;
    const persistDraft = () => {
      if (isDirty()) {
        hubDrafts.schedule(ROTINAS_BUILDER_DRAFT_KEY, () =>
          isDirty() ? draft : null,
        );
      } else {
        hubDrafts.clear(ROTINAS_BUILDER_DRAFT_KEY);
      }
    };
    const closeBuilder = (clearSaved: boolean, restoreFocus = true) => {
      saveBtn = null;
      flushBuilderDraft = null;
      activeCancelRequest = null;
      activeEscapeHandler = null;
      activeInitialFocus = null;
      editingRoutineId = null;
      if (clearSaved) hubDrafts.clear(ROTINAS_BUILDER_DRAFT_KEY);
      // focus-guard: allow (inline editor close restores trigger focus)
      clear(inspectorBox);
      inspectorBox.hidden = true;
      inspectorBackdrop.hidden = true;
      workspace.classList.remove("has-inspector");
      syncEditingCard();
      inspectorModalHost.deactivate({ restoreFocus: false });
      builderScope.close(restoreFocus);
    };
    flushBuilderDraft = () => {
      if (isDirty()) {
        hubDrafts.save(ROTINAS_BUILDER_DRAFT_KEY, draft);
      } else {
        hubDrafts.clear(ROTINAS_BUILDER_DRAFT_KEY);
      }
    };
    const requestCancel = () => {
      if (saving) return;
      if (!isDirty()) {
        closeBuilder(true);
        return;
      }
      confirmingDiscard = true;
      focusDiscardConfirm = true;
      desenharCorpo();
    };
    activeCancelRequest = requestCancel;
    const error = sectionNoticeSlot();
    const resolveErrorControls = (campo: ErroRascunhoCampo): HTMLElement[] => {
      switch (campo.tipo) {
        case "nome": {
          const el = body.querySelector<HTMLElement>(
            '[data-focus-key="rotina-nome"], input[aria-label="Nome da rotina"]',
          );
          return el ? [el] : [];
        }
        case "hora": {
          const el = body.querySelector<HTMLElement>(
            'input[type="time"][aria-label="Horário"]',
          );
          return el ? [el] : [];
        }
        case "data": {
          const el = body.querySelector<HTMLElement>(
            'input[type="date"][aria-label="Data"]',
          );
          return el ? [el] : [];
        }
        case "dias": {
          const el = body.querySelector<HTMLElement>(
            '[data-focus-key="rotina-dia-0"]',
          );
          return el ? [el] : [];
        }
        case "vigia": {
          const el = body.querySelector<HTMLElement>(
            'select[aria-label="Vigia"], select',
          );
          return el ? [el] : [];
        }
        case "passos": {
          const el = body.querySelector<HTMLElement>(
            '[data-focus-key="rotina-add-step"]',
          );
          return el ? [el] : [];
        }
        case "passo": {
          const el = body.querySelector<HTMLElement>(
            campo.chave
              ? `[data-step-index="${campo.indice}"][data-field-key="${campo.chave}"]`
              : `[data-step-index="${campo.indice}"]`,
          );
          return el ? [el] : [];
        }
      }
    };
    const preview = h("div", {
      class: "av-quote",
      role: "region",
      "aria-label": "Prévia",
    });
    const inspectorShell = h("div", { class: "rotinas-inspector-shell" });
    const inspectorTitle = h("h2", {
      text: headingText ?? (draft.id ? t("Edit routine") : t("New routine")),
    });
    const closeBtn = h("button", {
      type: "button",
      class: "rotinas-inspector-close",
      "aria-label": t("Close inspector"),
      text: "×",
      onclick: requestCancel,
    });
    const inspectorHead = h(
      "div",
      { class: "rotinas-inspector-head" },
      inspectorTitle,
      closeBtn,
    );
    const body = scrollableRegion(
      h("div", { class: "rotinas-inspector-body av-settings" }),
      t("Routine inspector"),
    );
    const footer = h("div", { class: "rotinas-inspector-footer" });
    inspectorShell.addEventListener("keydown", (e) => {
      if ((e.ctrlKey || e.metaKey) && e.key === "Enter") {
        e.preventDefault();
        save();
      }
    });
    const vigiaNome = () => {
      const o = (v.vigias ?? []).find((x) => x.id === draft.vigia);
      return o
        ? o.target
          ? `${kindLabel(o.kind)}: ${o.target}`
          : kindLabel(o.kind)
        : undefined;
    };
    const updatePreview = () => {
      preview.textContent = previa(draft, vigiaNome());
    };

    function field(c: Campo, passo: Rascunho["passos"][number]): HTMLElement {
      const wrap = h(
        "label",
        { class: "hub-note" },
        h("div", { text: c.rotulo }),
      );
      const set = (valor: unknown) => {
        passo.argumentos[c.chave] = valor;
        updatePreview();
        persistDraft();
      };
      const atual = passo.argumentos[c.chave];
      switch (c.tipo) {
        case "slider": {
          const out = h("span", { text: `${Number(atual ?? c.min ?? 0)}%` });
          const input = h("input", {
            type: "range",
            min: String(c.min ?? 0),
            max: String(c.max ?? 100),
            value: String(atual ?? c.min ?? 0),
            "aria-label": c.rotulo,
          }) as HTMLInputElement;
          input.addEventListener("input", () => {
            out.textContent = `${input.value}%`;
            set(Number(input.value));
          });
          wrap.append(h("div", { class: "av-actions" }, input, out));
          break;
        }
        case "opcoes": {
          const opcoes = [...(c.opcoes ?? [])];
          if (typeof atual === "string" && !opcoes.some(([id]) => id === atual))
            opcoes.push([atual, atual]);
          wrap.append(
            select(
              opcoes,
              String(atual ?? opcoes[0]?.[0] ?? ""),
              (valor) => {
                passo.argumentos = { ...passo.argumentos, [c.chave]: valor };
                const esquema = v.ferramentas.find(
                  (x) => x.id === passo.ferramenta,
                )?.esquema;
                // Os campos que a nova ação usa e são obrigatórios entram com o valor de partida.
                for (const extra of camposVisiveis(
                  passo.ferramenta,
                  esquema,
                  passo.argumentos,
                )) {
                  if (extra.obrigatorio && !(extra.chave in passo.argumentos))
                    passo.argumentos[extra.chave] = valorInicial(
                      passo.ferramenta,
                      extra,
                    );
                }
                persistDraft();
                desenharCorpo();
              },
              c.rotulo,
            ),
          );
          break;
        }
        case "interruptor":
          wrap.append(toggle(Boolean(atual), (valor) => set(valor), c.rotulo));
          break;
        case "numero": {
          const input = h("input", {
            type: "number",
            class: "hub-input",
            value: atual === undefined ? "" : String(atual),
            "aria-label": c.rotulo,
          }) as HTMLInputElement;
          if (c.min !== undefined) input.setAttribute("min", String(c.min));
          if (c.max !== undefined) input.setAttribute("max", String(c.max));
          input.addEventListener("input", () => {
            if (input.value === "") delete passo.argumentos[c.chave];
            else passo.argumentos[c.chave] = Number(input.value);
            updatePreview();
            persistDraft();
          });
          wrap.append(input);
          break;
        }
        case "lista_numeros": {
          const input = h("input", {
            type: "text",
            class: "hub-input",
            value: Array.isArray(atual) ? atual.join(", ") : "",
            "aria-label": c.rotulo,
          }) as HTMLInputElement;
          input.addEventListener("input", () => set(lerNumeros(input.value)));
          wrap.append(input);
          break;
        }
        default: {
          const input = h("input", {
            type: "text",
            class: "hub-input",
            value: typeof atual === "string" ? atual : "",
            "aria-label": c.rotulo,
          }) as HTMLInputElement;
          if (c.maxLength) input.setAttribute("maxlength", String(c.maxLength));
          input.addEventListener("input", () => set(input.value));
          wrap.append(input);
        }
      }
      return wrap;
    }

    const stepIds = new WeakMap<object, number>();
    let nextStepId = 0;
    const stepKey = (passo: object) => {
      let id = stepIds.get(passo);
      if (id === undefined) {
        id = ++nextStepId;
        stepIds.set(passo, id);
      }
      return id;
    };

    function stepCard(i: number): HTMLElement {
      const passo = draft.passos[i];
      const f = v.ferramentas.find((x) => x.id === passo.ferramenta);
      // O selo vem do risco do registro, nunca da tela.
      const selo = seloRisco(f?.risco);
      const stepTitle = `${i + 1}. ${nomeFerramenta(passo.ferramenta)}`;
      const head = h(
        "div",
        { class: "av-actions" },
        icon(iconeFerramenta(passo.ferramenta)),
        h("h4", {
          class: "hub-sub-heading av-step-title",
          text: stepTitle,
        }),
      );
      if (selo) head.append(h("span", { class: "hub-chip", text: selo }));
      const card = h("div", { class: "av-card" }, head);
      if (!f) {
        card.append(
          alertBanner({
            class: "hub-note ac-error",
            dedupeKey: `rotina-ferramenta-indisponivel:${passo.ferramenta}`,
            text: "Esta ferramenta não está disponível agora.",
          }),
        );
      } else {
        for (const c of camposVisiveis(
          passo.ferramenta,
          f.esquema,
          passo.argumentos,
        )) {
          // Um campo de uma opção só (a ação única de "Abrir aplicativo") não precisa aparecer.
          if (c.tipo === "opcoes" && (c.opcoes?.length ?? 0) <= 1) continue;
          card.append(field(c, passo));
        }
      }
      const key = stepKey(passo);
      const upBtn = contextualButton(
        "Subir",
        stepTitle,
        () => {
          draft.passos = moverPasso(draft.passos, i, -1);
          persistDraft();
          desenharCorpo();
        },
        "",
        true,
      );
      upBtn.setAttribute("data-focus-key", `rotina-step-${key}-up`);
      const downBtn = contextualButton(
        "Descer",
        stepTitle,
        () => {
          draft.passos = moverPasso(draft.passos, i, 1);
          persistDraft();
          desenharCorpo();
        },
        "",
        true,
      );
      downBtn.setAttribute("data-focus-key", `rotina-step-${key}-down`);
      const removeBtn = contextualButton(
        "Remover",
        stepTitle,
        () => {
          draft.passos = removerPasso(draft.passos, i);
          persistDraft();
          desenharCorpo();
        },
        "danger",
        true,
      );
      removeBtn.setAttribute("data-focus-key", `rotina-step-${key}-remove`);
      card.append(h("div", { class: "av-actions" }, upBtn, downBtn, removeBtn));
      return card;
    }

    function picker(): HTMLElement {
      const grid = h("div", { class: "av-list" });
      for (const f of ferramentasDisponiveis(v.ferramentas)) {
        const selo = seloRisco(f.risco);
        const card = h(
          "button",
          {
            type: "button",
            class: "av-card",
            onclick: () => {
              draft.passos = [
                ...draft.passos,
                {
                  ferramenta: f.id,
                  argumentos: argumentosIniciais(f.id, f.esquema),
                },
              ];
              picking = false;
              persistDraft();
              desenharCorpo();
            },
          },
          h(
            "div",
            { class: "av-actions" },
            icon(iconeFerramenta(f.id)),
            h("span", { class: "av-step-title", text: nomeFerramenta(f.id) }),
          ),
          h("div", { class: "hub-note", text: descricaoFerramenta(f) }),
        );
        if (selo) card.append(h("span", { class: "hub-chip", text: selo }));
        grid.append(card);
      }
      return grid;
    }

    function whenSection(): HTMLElement {
      const opcoes: [Quando, string][] = [
        ["nenhum", "Só quando eu pedir"],
        ["dia", "Todo dia"],
        ["semana", "Dias da semana"],
        ["uma_vez", "Uma vez"],
        ["vigia", "Quando um vigia avisar"],
      ];
      const sec = h(
        "div",
        { class: "av-settings" },
        cardHeading("Quando", "av-title"),
        segmented(opcoes, draft.quando, (q) => {
          draft = escolherQuando(draft, q);
          persistDraft();
          desenharCorpo();
        }),
      );
      const hora = h("input", {
        type: "time",
        class: "hub-input",
        value: draft.hora,
        "aria-label": "Horário",
      }) as HTMLInputElement;
      hora.addEventListener("input", () => {
        draft.hora = hora.value;
        updatePreview();
        persistDraft();
      });
      const ate = h("input", {
        type: "date",
        class: "hub-input",
        value: draft.ate,
        "aria-label": "Até (opcional)",
      }) as HTMLInputElement;
      ate.addEventListener("input", () => {
        draft.ate = ate.value;
        updatePreview();
        persistDraft();
      });
      if (draft.quando === "semana") {
        const chips = h("div", { class: "hub-chips" });
        DIAS_CURTOS.forEach((nome, i) => {
          chips.append(
            h("button", {
              type: "button",
              class: draft.dias.includes(i)
                ? "hub-btn small primary"
                : "hub-btn small",
              "data-focus-key": `rotina-dia-${i}`,
              "aria-pressed": draft.dias.includes(i),
              text: nome,
              onclick: () => {
                draft = alternarDia(draft, i);
                persistDraft();
                desenharCorpo();
              },
            }),
          );
        });
        sec.append(chips);
      }
      if (draft.quando === "dia" || draft.quando === "semana") {
        sec.append(
          h(
            "div",
            { class: "av-actions" },
            h("span", { class: "hub-note", text: "às" }),
            hora,
            h("span", { class: "hub-note", text: "até (opcional)" }),
            ate,
          ),
        );
      }
      if (draft.quando === "uma_vez") {
        const data = h("input", {
          type: "date",
          class: "hub-input",
          value: draft.data,
          "aria-label": "Data",
        }) as HTMLInputElement;
        data.addEventListener("input", () => {
          draft.data = data.value;
          updatePreview();
          persistDraft();
        });
        sec.append(
          h(
            "div",
            { class: "av-actions" },
            data,
            h("span", { class: "hub-note", text: "às" }),
            hora,
          ),
        );
      }
      if (draft.quando === "vigia") {
        const opcoesVigia: [string, string][] = [["", "Escolha um vigia"]];
        for (const o of v.vigias)
          opcoesVigia.push([
            o.id,
            o.target ? `${kindLabel(o.kind)}: ${o.target}` : kindLabel(o.kind),
          ]);
        if (draft.vigia && !v.vigias.some((o) => o.id === draft.vigia))
          opcoesVigia.push([draft.vigia, "Um vigia que não existe mais"]);
        sec.append(
          select(
            opcoesVigia,
            draft.vigia,
            (id) => {
              draft.vigia = id;
              updatePreview();
              persistDraft();
            },
            "Vigia",
          ),
        );
        if (v.vigias.length === 0)
          sec.append(
            h("div", {
              class: "hub-note",
              text: "Você ainda não criou nenhum vigia.",
            }),
          );
      }
      return sec;
    }

    function desenharCorpo() {
      redrawPreservingFocus(body, () => {
        desenharCorpoInner();
      });
    }

    function desenharCorpoInner() {
      inspectorTitle.textContent =
        headingText ?? (draft.id ? t("Edit routine") : t("New routine"));
      const name = h("input", {
        type: "text",
        class: "hub-input",
        maxlength: String(v.maxNome),
        value: draft.nome,
        "aria-label": "Nome da rotina",
        placeholder: "Nome da rotina",
        "data-focus-key": "rotina-form-name",
      }) as HTMLInputElement;
      name.addEventListener("input", () => {
        draft.nome = name.value;
        persistDraft();
      });
      if (showRestoredBanner) {
        body.append(
          createDraftRecoveryStrip(
            "Rascunho de rotina restaurado",
            "Descartar",
            () => closeBuilder(true),
          ),
        );
      }
      const modelos = modelosDisponiveis(v.ferramentas);
      if (!draft.id && modelos.length > 0) {
        const linha = h("div", { class: "hub-chips" });
        for (const m of modelos) {
          linha.append(
            h("button", {
              type: "button",
              class: "hub-btn small",
              title: m.descricao,
              text: m.nome,
              onclick: () => {
                draft = aplicarModelo(m);
                showRestoredBanner = false;
                persistDraft();
                desenharCorpo();
              },
            }),
          );
        }
        body.append(
          h("div", {
            class: "hub-note",
            text: "Comece por um modelo e ajuste (nada é salvo até você clicar em Salvar):",
          }),
          linha,
        );
      }
      body.append(name, whenSection(), cardHeading("O que fazer", "av-title"));
      if (draft.passos.length === 0)
        body.append(
          h("div", { class: "hub-note", text: "Nenhum passo ainda." }),
        );
      for (let i = 0; i < draft.passos.length; i++) body.append(stepCard(i));
      const stepPickerToggle = button(
        picking ? "Cancelar" : "+ Adicionar passo",
        () => {
          picking = !picking;
          desenharCorpo();
        },
        "",
        true,
      );
      stepPickerToggle.setAttribute(
        "data-focus-key",
        "rotina-step-picker-toggle",
      );
      stepPickerToggle.setAttribute("aria-expanded", String(picking));
      if (picking) {
        body.append(
          picker(),
          h("div", { class: "av-actions" }, stepPickerToggle),
        );
      } else {
        body.append(h("div", { class: "av-actions" }, stepPickerToggle));
      }
      updatePreview();
      body.append(
        cardHeading("Prévia", "av-title"),
        preview,
        h("div", {
          class: "hub-note",
          text: "Salvar nunca executa a rotina, e qualquer mudança pede a sua aprovação de novo.",
        }),
        error.el,
      );
      if (confirmingDiscard) {
        const shouldFocusKeep = focusDiscardConfirm;
        focusDiscardConfirm = false;
        createDraftDiscardConfirm(
          "Descartar rascunho?",
          "Manter",
          "Descartar",
          () => {
            confirmingDiscard = false;
            desenharCorpo();
          },
          () => closeBuilder(true),
          { host: body, autoFocus: shouldFocusKeep },
        );
      }
      redrawPreservingFocus(footer, () => {
        const nextSaveBtn = button("Salvar", save, "primary", true);
        nextSaveBtn.setAttribute("data-focus-key", "rotina-form-save");
        saveBtn = nextSaveBtn;
        syncSaveButton();
        const cancelBtn = button("Cancelar", requestCancel, "", true);
        cancelBtn.setAttribute("data-focus-key", "rotina-form-cancel");
        footer.append(
          h(
            "div",
            { class: "av-actions rotinas-inspector-actions" },
            nextSaveBtn,
            cancelBtn,
          ),
        );
      });
    }

    const save = () => {
      if (saving || left) return;
      const problema = validarRascunhoDetalhado(
        draft,
        v.ferramentas,
        v.maxPassos,
      );
      if (problema) {
        error.show(problema.mensagem, {
          force: true,
          controls: resolveErrorControls(problema.campo),
          focusFirst: true,
          clearOnInput: true,
        });
        return;
      }
      saving = true;
      savingBuilder = true;
      syncSaveButton();
      const isNew = draft.id === null;
      const prevIds = new Set(v.rotinas.map((r) => r.id));
      const savedName = draft.nome.trim();
      void (async () => {
        try {
          const res = await RotinasBridge.save(
            montarEntrada(draft, v.ferramentas),
          );
          if (left) return;
          if (!res.ok) {
            error.show(res.error, { force: true });
            return;
          }
          saveBtn = null;
          flushBuilderDraft = null;
          activeCancelRequest = null;
          activeEscapeHandler = null;
          activeInitialFocus = null;
          editingRoutineId = null;
          hubDrafts.clear(ROTINAS_BUILDER_DRAFT_KEY);
          // focus-guard: allow (inline editor close restores trigger focus)
          clear(inspectorBox);
          inspectorBox.hidden = true;
          inspectorBackdrop.hidden = true;
          workspace.classList.remove("has-inspector");
          inspectorModalHost.deactivate({ restoreFocus: false });
          show(res);
          syncEditingCard();
          if (isNew && Array.isArray(res.value?.rotinas)) {
            const created =
              res.value.rotinas.find(
                (r) => !prevIds.has(r.id) && r.nome.trim() === savedName,
              ) ??
              res.value.rotinas.find((r) => !prevIds.has(r.id)) ??
              res.value.rotinas.find((r) => r.nome.trim() === savedName) ??
              null;
            if (created) {
              showUndoBar({ id: created.id, nome: created.nome });
            }
          }
          builderScope.close(true);
        } catch (err) {
          if (left) return;
          error.show(userErrorText(err, "Não foi possível salvar a rotina."), {
            force: true,
          });
        } finally {
          saving = false;
          savingBuilder = false;
          if (!left) {
            syncSaveButton();
          }
        }
      })();
    };

    const getInitialFocus = () =>
      (body.querySelector(
        '[data-focus-key="rotina-form-name"]',
      ) as HTMLElement | null) ??
      getFocusable(body)[0] ??
      null;
    const handleEscape = () => {
      if (saving) return;
      if (picking) {
        picking = false;
        desenharCorpo();
        (
          body.querySelector(
            '[data-focus-key="rotina-step-picker-toggle"]',
          ) as HTMLElement | null
        )?.focus();
      } else if (confirmingDiscard) {
        confirmingDiscard = false;
        desenharCorpo();
      } else {
        requestCancel();
      }
    };
    activeInitialFocus = getInitialFocus;
    activeEscapeHandler = handleEscape;

    inspectorShell.append(inspectorHead, body, footer);
    inspectorBox.append(inspectorShell);
    desenharCorpo();
    inspectorBox.scrollIntoView?.({ block: "nearest" });
    builderScope.open({
      container: inspectorShell,
      trigger: () =>
        (triggerFocusKey
          ? (mainCol.querySelector(
              `[data-focus-key="${triggerFocusKey}"]`,
            ) as HTMLElement | null)
          : null) ??
        (listBox.querySelector(
          '[data-focus-key="rotina-new"]',
        ) as HTMLElement | null) ??
        getFocusable(listBox)[0] ??
        null,
      initialFocus: getInitialFocus,
      autoFocus: !restored,
      shouldHandleEscape: () => !inspectorModalHost.isActive(),
      onEscape: handleEscape,
    });
    syncInspectorModal(!restored);
  }

  function draw() {
    if (!view) return;
    const v = view;
    deleteConfirm.close(false);
    propostas.setRotinaProposals(v.propostas);
    syncComposer();
    // A barra "aguardando aprovação" some também quando a rotina já foi aprovada: Desfazer não vale mais.
    const salva = lastSaved
      ? v.rotinas.find((r) => r.id === lastSaved?.id)
      : undefined;
    if (lastSaved && (!salva || salva.aprovada)) {
      clearUndoBar();
    }
    redrawPreservingFocus(
      listBox,
      () => {
        const newHeaderBtn = button(
          t("New routine"),
          () => drawForm(null, undefined, "rotina-new"),
          "",
          true,
        );
        newHeaderBtn.setAttribute("data-focus-key", "rotina-new");
        listBox.append(
          h(
            "div",
            { class: "rotinas-section-head" },
            sectionHeading(t("Your routines"), "av-title"),
            v.rotinas.length > 0 ? newHeaderBtn : null,
          ),
        );
        if (v.rotinas.length === 0) {
          const modelos = modelosDisponiveis(v.ferramentas);
          const newEmptyBtn = button(
            t("New routine"),
            () => drawForm(null, undefined, "rotina-new"),
            "primary",
            true,
          );
          newEmptyBtn.setAttribute("data-focus-key", "rotina-new");
          const actions: HTMLElement[] = [
            newEmptyBtn,
            ...modelos.map((m) =>
              h("button", {
                type: "button",
                class: "hub-btn small hub-template-chip",
                title: m.descricao,
                text: m.nome,
                "data-focus-key": `rotina-template-${m.id}`,
                onclick: () =>
                  drawForm(null, aplicarModelo(m), `rotina-template-${m.id}`),
              }),
            ),
          ];
          const detail =
            modelos.length > 0
              ? "Comece do zero ou abra um modelo pronto para revisar antes de salvar."
              : "Crie uma rotina para revisar cada passo antes de aprovar.";
          const emptyCard = emptyState(
            t("No routines yet. Nothing runs by itself."),
            detail,
            actions,
          );
          emptyCard.classList.add("hub-state-compact");
          listBox.append(emptyCard);
          return;
        }
        for (const r of v.rotinas) listBox.append(routineCard(r));
      },
      { fallback: () => getFocusable(propostas.el)[0] ?? null },
    );
  }

  function drawConfirmacoes() {
    if (left) return;
    redrawPreservingFocus(
      confirmacaoBox,
      () => {
        if (confirmacoesPendentes.length === 0) return;
        confirmacaoBox.append(
          sectionHeading(t("Mission step confirmations"), "av-title"),
        );
        for (const item of confirmacoesPendentes) {
          const busy = confirmacoesEmEnvio.has(item.ocorrenciaId);
          const checking = confirmacoesVerificando.has(item.ocorrenciaId);
          const isMissao = item.tipo === "missao";
          const isDiscreto = item.discreto;
          const titulo = isDiscreto
            ? t("Pending confirmation")
            : isMissao
              ? item.motivo || t("Waiting for your approval")
              : nomeFerramenta(item.ferramenta);
          const { el: card, heading } = assistantCard(titulo, {
            className: "av-card",
            headingClassName: "av-title",
            attrs: {
              "data-kind": "missao-confirmacao",
              "data-tipo": item.tipo,
              "data-discreto": String(isDiscreto),
              "data-ocorrencia": item.ocorrenciaId,
              "data-risco": item.riscoAlto ? "alto" : "medio",
            },
          });
          const erroCard = confirmacoesMensagens.get(item.ocorrenciaId);
          const erroNota = erroCard
            ? alertBanner({
                class: "hub-note ac-error",
                silent: true,
                text: erroCard,
              })
            : null;
          const botoes: HTMLButtonElement[] = [];
          if (isDiscreto) {
            const recheckBtn = contextualButton(
              t("Check again"),
              titulo,
              () => void reverConfirmacaoDiscreta(item),
              "",
              true,
            );
            recheckBtn.classList.add("rotinas-confirm-recheck");
            recheckBtn.replaceChildren(
              icon("refresh"),
              h("span", { text: t("Check again") }),
            );
            recheckBtn.setAttribute(
              "data-focus-key",
              `missao-confirmacao-${item.ocorrenciaId}-recheck`,
            );
            // Keep focusable while checking so redrawPreservingFocus stays on Check again.
            setButtonBusy(recheckBtn, busy, busy || checking);
            botoes.push(recheckBtn);
          } else {
            const aprovarBtn = contextualButton(
              t("Approve"),
              titulo,
              () => void responderConfirmacao(item, "aprovar"),
              "primary",
              true,
            );
            aprovarBtn.setAttribute(
              "data-focus-key",
              `missao-confirmacao-${item.ocorrenciaId}-approve`,
            );
            setButtonBusy(aprovarBtn, busy, busy);
            botoes.push(aprovarBtn);
          }
          const recusarBtn = contextualButton(
            t("Reject"),
            titulo,
            () => void responderConfirmacao(item, "recusar"),
            "danger",
            true,
          );
          recusarBtn.setAttribute(
            "data-focus-key",
            `missao-confirmacao-${item.ocorrenciaId}-reject`,
          );
          setButtonBusy(recusarBtn, busy, busy);
          botoes.push(recusarBtn);
          if (isDiscreto) {
            const badge = h(
              "span",
              { class: "rotinas-privacy-badge" },
              icon("lock"),
              h("span", { text: t("Hidden while screen sharing") }),
            );
            const headRow = h(
              "div",
              { class: "rotinas-confirm-head" },
              heading,
              badge,
            );
            const privacyNotice = h(
              "div",
              { class: "rotinas-privacy-notice" },
              icon("eyeOff"),
              h("p", {
                text: t(
                  "Details and Approve are hidden while screen sharing or screen lock is active. This card refreshes automatically when sharing ends.",
                ),
              }),
            );
            const statusNota = h("div", {
              class: "hub-note",
              text:
                confirmacoesStatusDiscreto.get(item.ocorrenciaId) ??
                t(
                  "Waiting for screen sharing to end. You can check again now or reject this step.",
                ),
            });
            card.append(headRow, privacyNotice, statusNota);
            if (erroNota) card.append(erroNota);
            card.append(
              h(
                "div",
                { class: "av-actions rotinas-confirm-actions" },
                ...botoes,
              ),
            );
          } else {
            const riscoNota = h("div", {
              class: item.riscoAlto ? "hub-note ac-error" : "hub-note",
              text: isMissao
                ? item.riscoAlto
                  ? riscoPassoLabel(true)
                  : t("Waiting for your approval")
                : riscoPassoLabel(item.riscoAlto),
            });
            const motivoNota = !isMissao
              ? h("div", {
                  class: "hub-note",
                  text: item.motivo || nomeFerramenta(item.ferramenta),
                })
              : null;
            card.append(heading, riscoNota);
            if (motivoNota) card.append(motivoNota);
            if (erroNota) card.append(erroNota);
            card.append(h("div", { class: "av-actions" }, ...botoes));
          }
          confirmacaoBox.append(card);
        }
      },
      { fallback: () => getFocusable(missoes.el)[0] ?? null },
    );
  }

  syncConfirmacoesComMissoes = (fichasAtualizadas) => {
    const ids = new Set(fichasAtualizadas.map((f) => f.id));
    const estadosPorId = new Map(
      fichasAtualizadas.map((f) => [f.id, f.estado]),
    );
    let mudou = false;
    for (let i = confirmacoesPendentes.length - 1; i >= 0; i--) {
      const c = confirmacoesPendentes[i];
      const estado = estadosPorId.get(c.missaoId);
      const removeMissaoDuplicada = c.tipo === "missao" && ids.has(c.missaoId);
      const removePassoInativo =
        c.tipo === "passo" && (estado === "cancelada" || estado === "pausada");
      if (removeMissaoDuplicada || removePassoInativo) {
        confirmacoesPendentes.splice(i, 1);
        confirmacoesMensagens.delete(c.ocorrenciaId);
        confirmacoesStatusDiscreto.delete(c.ocorrenciaId);
        mudou = true;
      }
    }
    if (mudou) {
      drawConfirmacoes();
    }
  };

  async function responderConfirmacao(
    item: ConfirmacaoPassoNormalizada,
    decisao: DecisaoProativo,
  ) {
    if (left || confirmacoesEmEnvio.has(item.ocorrenciaId)) return;
    confirmacoesEmEnvio.add(item.ocorrenciaId);
    confirmacoesMensagens.delete(item.ocorrenciaId);
    drawConfirmacoes();
    let res: AskResult<RespostaProativo>;
    try {
      res = await MissoesBridge.responder(
        item.ocorrenciaId,
        item.versaoPedido,
        decisao,
        item.impressao,
      );
    } finally {
      confirmacoesEmEnvio.delete(item.ocorrenciaId);
    }
    if (left) return;
    if (!res.ok) {
      confirmacoesMensagens.set(item.ocorrenciaId, res.error);
      drawConfirmacoes();
      message.show(res.error, { force: true });
      return;
    }
    if (!respostaProativoValida(res.value)) {
      const fallback = t("Could not send your response right now.");
      confirmacoesMensagens.set(item.ocorrenciaId, fallback);
      drawConfirmacoes();
      message.show(fallback, { force: true });
      return;
    }
    const { resultado, mensagem } = res.value;
    if (resultado === "encaminhada" || resultado === "recusada") {
      const texto = mensagem || t("Could not send your response right now.");
      confirmacoesMensagens.set(item.ocorrenciaId, texto);
      drawConfirmacoes();
      message.show(texto, { force: true });
      return;
    }
    const idx = confirmacoesPendentes.findIndex(
      (c) => c.ocorrenciaId === item.ocorrenciaId,
    );
    if (idx >= 0) confirmacoesPendentes.splice(idx, 1);
    confirmacoesMensagens.delete(item.ocorrenciaId);
    confirmacoesStatusDiscreto.delete(item.ocorrenciaId);
    drawConfirmacoes();
    if (resultado === "ignorada") {
      if (mensagem) {
        message.show(mensagem, { force: true });
      }
      return;
    }
    message.clear();
    void missoes.reload();
  }

  const reload = () => {
    if (left) return Promise.resolve();
    if (!view) {
      // focus-guard: allow (non-interactive status slot)
      clear(stateBox);
      stateBox.append(loadingState(t("Loading routines…")));
    }
    return RotinasBridge.view().then(show);
  };
  /** O Rust diz quais passos ainda esperam: entra o que faltava, sai o respondido em outro lugar. */
  async function lerConfirmacoes(): Promise<
    { ok: true } | { ok: false; error: string | null }
  > {
    const res = await MissoesBridge.confirmacoes();
    if (left) return { ok: false, error: null };
    if (!res.ok) return { ok: false, error: res.error };
    if (!Array.isArray(res.value)) return { ok: false, error: null };
    const abertas = res.value
      .filter(confirmacaoPassoValida)
      .map(normalizarConfirmacaoProativo);
    const ids = new Set(abertas.map((c) => c.ocorrenciaId));
    const ficam = confirmacoesPendentes.filter(
      (c) =>
        c.tipo === "missao" ||
        (!ids.has(c.ocorrenciaId) && confirmacoesEmEnvio.has(c.ocorrenciaId)),
    );
    confirmacoesPendentes.splice(
      0,
      confirmacoesPendentes.length,
      ...ficam,
      ...abertas,
    );
    for (const id of [...confirmacoesStatusDiscreto.keys()]) {
      const atual = confirmacoesPendentes.find((c) => c.ocorrenciaId === id);
      if (!atual?.discreto) {
        confirmacoesStatusDiscreto.delete(id);
      }
    }
    drawConfirmacoes();
    return { ok: true };
  }
  async function reverConfirmacaoDiscreta(item: ConfirmacaoPassoNormalizada) {
    if (left || confirmacoesVerificando.has(item.ocorrenciaId)) return;
    confirmacoesVerificando.add(item.ocorrenciaId);
    confirmacoesMensagens.delete(item.ocorrenciaId);
    drawConfirmacoes();
    let resultado: { ok: true } | { ok: false; error: string | null };
    try {
      resultado = await lerConfirmacoes();
    } finally {
      confirmacoesVerificando.delete(item.ocorrenciaId);
    }
    if (left) return;
    if (!resultado.ok) {
      const erro =
        resultado.error ||
        t("Could not check pending confirmations right now.");
      confirmacoesMensagens.set(item.ocorrenciaId, erro);
      drawConfirmacoes();
      message.show(erro, { force: true });
      return;
    }
    const atual = confirmacoesPendentes.find(
      (c) => c.ocorrenciaId === item.ocorrenciaId,
    );
    if (atual?.discreto) {
      const aviso = t(
        "Screen sharing or screen lock is still active. Details remain hidden.",
      );
      confirmacoesStatusDiscreto.set(item.ocorrenciaId, aviso);
      drawConfirmacoes();
      report.show(aviso, { politeness: "polite", force: true });
      return;
    }
    confirmacoesStatusDiscreto.delete(item.ocorrenciaId);
    drawConfirmacoes();
    if (atual && !atual.discreto) {
      report.show(t("Confirmation details are now available."), {
        politeness: "polite",
        force: true,
      });
    }
  }
  const hasDiscreteConfirmacoes = () =>
    confirmacoesPendentes.some((c) => c.discreto);
  const refreshDiscreteConfirmacoes = () => {
    if (left || !hasDiscreteConfirmacoes()) return;
    const hasDiscreteMissao = confirmacoesPendentes.some(
      (c) => c.discreto && c.tipo === "missao",
    );
    void lerConfirmacoes();
    if (hasDiscreteMissao) void missoes.reload();
  };
  const onWindowFocus = () => {
    refreshDiscreteConfirmacoes();
  };
  const onVisibilityChange = () => {
    if (document.visibilityState !== "visible") return;
    refreshDiscreteConfirmacoes();
  };
  window.addEventListener?.("focus", onWindowFocus);
  document.addEventListener?.("visibilitychange", onVisibilityChange);
  const unlisten = await onEvent("rotinas-changed", () => {
    void reload();
    void propostas.reload();
  });
  const unlistenMissoes = await onEvent("proativo-missoes-changed", () => {
    if (left) return;
    void missoes.reload();
    void lerConfirmacoes();
  });
  const unlistenConfirmacoesRefresh = await onEvent(
    "proativo-confirmacoes-refresh",
    () => {
      if (left) return;
      const hasDiscreteMissao = confirmacoesPendentes.some(
        (c) => c.discreto && c.tipo === "missao",
      );
      void lerConfirmacoes();
      if (hasDiscreteMissao) void missoes.reload();
    },
  );
  const unlistenConfirmacao = await onEvent<ConfirmacaoPassoEvento>(
    "proativo-missao-confirmacao",
    (payload) => {
      if (left || !confirmacaoPassoValida(payload)) return;
      const ev = normalizarConfirmacaoProativo(payload);
      if (ev.tipo === "missao" && missoes.hasMission(ev.missaoId)) {
        if (missoesCarregadas && !missoes.isAwaitingApproval(ev.missaoId)) {
          void missoes.reload();
        }
        return;
      }
      if (
        confirmacoesPendentes.some((c) => c.ocorrenciaId === ev.ocorrenciaId)
      ) {
        return;
      }
      confirmacoesPendentes.push(ev);
      drawConfirmacoes();
      if (ev.tipo === "missao" && missoesCarregadas) {
        void missoes.reload();
      }
    },
  );
  ctx.onLeave = () => {
    left = true;
    narrowQuery?.removeEventListener?.("change", onNarrowChange);
    window.removeEventListener?.("focus", onWindowFocus);
    document.removeEventListener?.("visibilitychange", onVisibilityChange);
    inspectorModalHost.deactivate({ restoreFocus: false });
    builderScope.close(false);
    flushBuilderDraft?.();
    flushBuilderDraft = null;
    activeCancelRequest = null;
    activeEscapeHandler = null;
    activeInitialFocus = null;
    unlisten();
    unlistenMissoes();
    unlistenConfirmacoesRefresh();
    unlistenConfirmacao();
  };
  await Promise.all([
    reload(),
    missoes.reload(),
    propostas.reload(),
    lerConfirmacoes(),
  ]);
  syncUnifiedLoadError();
}
