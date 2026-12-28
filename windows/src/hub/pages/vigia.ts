// Página "Resumo e vigias" do Hub (J9): o resumo do dia, o aviso antes do compromisso e os vigias.
// Tudo vem desligado e só o dono liga. Os vigias nunca chamam um modelo. Não há timer: a página lê
// quando abre e quando o Rust avisa que mudou. O nome de uma conversa e qualquer conteúdo de
// compromisso, tarefa ou e-mail entram na tela como texto (textContent), nunca como HTML.

import type { AskResult } from "../../core/ask";
import {
  type AcaoInteresse,
  type InteresseRadar,
  type ListaInteresses,
  InteressesBridge,
  acoesDoInteresse,
  desdeLabel,
  fonteLabel,
  formatRadarTarget,
  listaInteressesValida,
  parseRadarTarget,
  statusMonitoramentoRadar,
  validarUrlRadar,
  vigiaDoInteresse,
} from "../../core/interesses";
import {
  alertBanner,
  announce,
  bindFieldError,
  clearFieldError,
  liveBannerSlot,
  resetBannerDedupe,
  statusBanner,
} from "../../core/live-region";
import { AvisosBridge } from "../../core/avisos";
import { scrollIntoViewRespectingMotion } from "../../core/motion";
import { SNOOZE_PRESETS, snoozePresetDurationMs } from "../../core/snooze";
import { getFocusable, redrawPreservingFocus } from "../../views/a11y";
import { clear, h, setExpanded } from "../../views/dom";
import { Bridge, onEvent } from "../../core/bridge";
import { formatUserError } from "../../core/user-error";
import {
  KINDS,
  VigiaBridge,
  alertBriefText,
  buildsSummaryValue,
  ciDetail,
  ciLabel,
  ciSummaryValue,
  clampInterval,
  clock,
  countValue,
  failureNote,
  kindLabel,
  kindNote,
  needsTarget,
  nextLabel,
  parseKeywords,
  quotaSummaryValue,
  resultLabel,
  safeExternalPrUrl,
  shortClock,
  targetError,
  testPreviewItemDetail,
  testPreviewSummary,
  timeLabel,
  type AfterBrief,
  type AlertBrief,
  type BeforeBrief,
  type HistEntry,
  type RadarAmostra,
  type SummaryBrief,
  type VigiaKind,
  type VigiaResult,
  type VigiaTestPreview,
  type VigiaView,
  type Watcher,
} from "../../core/vigia";
import { t } from "../../i18n/runtime";
import type { HubContext } from "../shell";
import {
  anchor,
  assistantCard,
  autoPausedCard,
  button,
  cardHeading,
  contextualButton,
  contextualLabel,
  createInlineConfirmScope,
  createInlineEditorScope,
  emptyState,
  errorState,
  sectionHeading,
  sectionNoticeSlot,
  select,
  textInput,
  toggle,
} from "../ui";

const seenBriefs = {
  resumo: 0,
  antes: 0,
  depois: 0,
  vigia: 0,
};

/** @internal Reinicia o rastreamento de resumos/alertas já vistos na sessão (uso em testes). */
export function resetSeenBriefs() {
  seenBriefs.resumo = 0;
  seenBriefs.antes = 0;
  seenBriefs.depois = 0;
  seenBriefs.vigia = 0;
}

function recordUnseenBriefs(v: VigiaView) {
  if (v.latestSummary && v.latestSummary.atMs > seenBriefs.resumo) {
    seenBriefs.resumo = v.latestSummary.atMs;
  }
  let maxBefore = 0;
  for (const b of v.recentBefores ?? []) {
    if (b.atMs > maxBefore) maxBefore = b.atMs;
  }
  if (maxBefore > seenBriefs.antes) {
    seenBriefs.antes = maxBefore;
  }
  let maxAfter = 0;
  for (const a of v.recentAfters ?? []) {
    if (a.atMs > maxAfter) maxAfter = a.atMs;
  }
  if (maxAfter > seenBriefs.depois) {
    seenBriefs.depois = maxAfter;
  }
  let maxAlert = 0;
  for (const a of v.recentAlerts ?? []) {
    if (a.atMs > maxAlert) maxAlert = a.atMs;
  }
  if (maxAlert > seenBriefs.vigia) {
    seenBriefs.vigia = maxAlert;
  }
}

function isValidView(value: VigiaView | null | undefined): value is VigiaView {
  return value != null && Array.isArray(value.vigias);
}

function defaultInterval(
  defaults: Partial<Record<VigiaKind, number>> | null | undefined,
  kind: VigiaKind,
  fallback: number,
): number {
  const value = defaults?.[kind];
  return typeof value === "number" && Number.isFinite(value) ? value : fallback;
}

/** Rótulo de uma ação. Recusar um sugerido é uma ação própria, e o botão diz isso. */
function rotuloAcao(acao: AcaoInteresse): string {
  switch (acao) {
    case "aceitar":
      return t("Accept");
    case "recusar":
      return t("Decline");
    case "pausar":
      return t("Pause");
    case "retomar":
      return t("Resume");
    default:
      return t("Remove");
  }
}

export interface InteressesRadarOpts {
  watchers?: Watcher[];
  isActive?: () => boolean;
  onAttachSource?: (
    interestId: string,
    url: string,
  ) => Promise<VigiaResult<VigiaView>>;
  onUpdateSource?: (
    watcherId: string,
    interestId: string,
    url: string,
  ) => Promise<VigiaResult<VigiaView>>;
  onListaChange?: (lista: ListaInteresses) => void;
}

/**
 * Seção "Interesses do radar" da página de vigias. Quem escreve um tema novo usa o campo "Novo
 * interesse" (Enter também envia). Ativos e pausados mostram Pausar ou Continuar e Remover (que pede
 * confirmação), além do estado do monitoramento e a opção de vincular ou editar uma fonte permitida;
 * sugeridos mostram Aceitar e Recusar. Cada botão manda o pedido de um interesse pelo id.
 * Nada muda sem o clique do dono. Sem timer: relê ao abrir e depois de cada ação.
 */
export function interessesRadarSecao(opts: InteressesRadarOpts = {}): {
  el: HTMLElement;
  reload: () => Promise<void>;
  setWatchers: (next: Watcher[], redraw?: boolean) => void;
  getLista: () => ListaInteresses | null;
  cleanup: () => void;
} {
  const el = h("div", { class: "vg-card vg-radar-interesses" });
  const isActive = opts.isActive ?? (() => true);
  const confirm = createInlineConfirmScope();
  const attachScope = createInlineEditorScope();
  const corrigirScope = createInlineEditorScope();
  let lista: ListaInteresses | null = null;
  let watchers: Watcher[] = opts.watchers ? [...opts.watchers] : [];
  let erro = "";
  let erroVinculo = false;
  let urlErrorId: string | null = null;
  let urlErrorBanner: HTMLElement | null = null;
  let ocupado = false;
  // O que o dono digitou no campo: fica se a criação falhar, e some quando o tema entra.
  let rascunho = "";
  // Formulário inline para vincular ou editar uma URL permitida em um tema ativo.
  let vinculandoId: string | null = null;
  let vinculandoWatcherId: string | null = null;
  let urlRascunho = "";
  // Formulário inline para corrigir o tema de um interesse sugerido ou ativo.
  let corrigindoId: string | null = null;
  let temaRascunho = "";
  let erroCorrecao = "";
  let corrigirErrorId: string | null = null;
  let corrigirErrorBanner: HTMLElement | null = null;

  function aplicar(r: AskResult<ListaInteresses>) {
    if (!isActive()) return;
    erroVinculo = false;
    if (r.ok && listaInteressesValida(r.value)) {
      lista = r.value;
      erro = "";
      resetBannerDedupe("vigia-interesses-erro", "assertive");
      opts.onListaChange?.(lista);
    } else {
      erro = r.ok ? t("Could not read the radar interests.") : r.error;
    }
    draw();
  }

  function agir(id: string, acao: AcaoInteresse) {
    if (ocupado || !isActive()) return;
    ocupado = true;
    erro = "";
    erroVinculo = false;
    resetBannerDedupe("vigia-interesses-erro", "assertive");
    void InteressesBridge.acao(id, acao).then((r) => {
      ocupado = false;
      if (!isActive()) return;
      aplicar(r);
    });
  }

  function criar() {
    if (ocupado || !isActive()) return;
    ocupado = true;
    erro = "";
    erroVinculo = false;
    resetBannerDedupe("vigia-interesses-erro", "assertive");
    void InteressesBridge.criar(rascunho).then((r) => {
      ocupado = false;
      if (!isActive()) return;
      if (r.ok) rascunho = "";
      aplicar(r);
    });
  }

  function abrirVinculo(item: InteresseRadar, watcher: Watcher | null = null) {
    if (!isActive()) return;
    if (corrigindoId) {
      corrigindoId = null;
      temaRascunho = "";
      erroCorrecao = "";
      resetBannerDedupe("vigia-interesses-corrigir-erro", "assertive");
      corrigirScope.close(false);
    }
    erro = "";
    erroVinculo = false;
    resetBannerDedupe("vigia-interesses-erro", "assertive");
    vinculandoId = item.id;
    vinculandoWatcherId = watcher?.id ?? null;
    if (watcher) {
      const parsed = parseRadarTarget(watcher.targetId || watcher.target);
      urlRascunho =
        parsed?.url ??
        (watcher.target && !watcher.target.includes("|") ? watcher.target : "");
    } else {
      urlRascunho = "";
    }
    draw();
    const attachRow = el.querySelector(
      ".vg-radar-attach-row",
    ) as HTMLElement | null;
    if (attachRow) {
      const urlInput = attachRow.querySelector(
        ".vg-radar-url-input",
      ) as HTMLElement | null;
      attachScope.open({
        container: attachRow,
        initialFocus: urlInput,
        triggerFocusKey: watcher
          ? `radar-${item.id}-edit-source`
          : `radar-${item.id}-attach`,
        focusRoot: el,
        onEscape: cancelarVinculo,
      });
    }
  }

  function cancelarVinculo() {
    erro = "";
    erroVinculo = false;
    resetBannerDedupe("vigia-interesses-erro", "assertive");
    vinculandoId = null;
    vinculandoWatcherId = null;
    urlRascunho = "";
    draw();
    attachScope.close(isActive());
  }

  function abrirCorrecao(item: InteresseRadar) {
    if (!isActive()) return;
    if (vinculandoId) {
      vinculandoId = null;
      vinculandoWatcherId = null;
      urlRascunho = "";
      erroVinculo = false;
      attachScope.close(false);
    }
    erro = "";
    erroVinculo = false;
    erroCorrecao = "";
    resetBannerDedupe("vigia-interesses-erro", "assertive");
    resetBannerDedupe("vigia-interesses-corrigir-erro", "assertive");
    corrigindoId = item.id;
    temaRascunho = item.tema;
    draw();
    const corrigirRow = el.querySelector(
      ".vg-radar-corrigir-row",
    ) as HTMLElement | null;
    if (corrigirRow) {
      const temaInput = corrigirRow.querySelector(
        ".vg-radar-tema-input",
      ) as HTMLElement | null;
      corrigirScope.open({
        container: corrigirRow,
        initialFocus: temaInput,
        triggerFocusKey: `radar-${item.id}-corrigir`,
        focusRoot: el,
        onEscape: cancelarCorrecao,
      });
    }
  }

  function cancelarCorrecao() {
    erroCorrecao = "";
    resetBannerDedupe("vigia-interesses-corrigir-erro", "assertive");
    corrigindoId = null;
    temaRascunho = "";
    draw();
    corrigirScope.close(isActive());
  }

  function salvarCorrecao(item: InteresseRadar) {
    if (ocupado || !isActive()) return;
    const novoTema = temaRascunho.trim();
    if (!novoTema) {
      erroCorrecao = "Escreva o tema que o radar deve acompanhar.";
      resetBannerDedupe("vigia-interesses-corrigir-erro", "assertive");
      draw();
      const temaInput = el.querySelector(
        `[data-focus-key="radar-${item.id}-tema-input"]`,
      ) as HTMLElement | null;
      temaInput?.focus?.();
      return;
    }
    ocupado = true;
    erroCorrecao = "";
    resetBannerDedupe("vigia-interesses-corrigir-erro", "assertive");
    const dono = document.activeElement;
    const idsAntes = lista
      ? new Set([...lista.ativos, ...lista.sugeridos].map((i) => i.id))
      : null;
    void InteressesBridge.acao(item.id, "corrigir", novoTema).then((r) => {
      ocupado = false;
      if (!isActive()) return;
      const donoAinda =
        !document.activeElement ||
        document.activeElement === document.body ||
        document.activeElement === dono;
      if (r.ok && listaInteressesValida(r.value)) {
        const todosDepois = [...r.value.ativos, ...r.value.sugeridos];
        const novoItem = idsAntes
          ? todosDepois.find((i) => !idsAntes.has(i.id))
          : undefined;
        const alvoId = novoItem?.id ?? item.id;
        corrigindoId = null;
        temaRascunho = "";
        erroCorrecao = "";
        corrigirScope.close(false);
        aplicar(r);
        if (donoAinda) {
          const btn = el.querySelector(
            `[data-focus-key="radar-${alvoId}-corrigir"]`,
          ) as HTMLElement | null;
          const savedRow = el.querySelector(
            `[data-interest-id="${alvoId}"]`,
          ) as HTMLElement | null;
          const fallback = savedRow ? getFocusable(savedRow)[0] : null;
          (btn ?? fallback)?.focus?.();
        }
      } else {
        erroCorrecao = r.ok
          ? t("Could not read the radar interests.")
          : r.error;
        draw();
        if (donoAinda) {
          const temaInput = el.querySelector(
            `[data-focus-key="radar-${item.id}-tema-input"]`,
          ) as HTMLElement | null;
          temaInput?.focus?.();
        }
      }
    });
  }

  function salvarVinculo(item: InteresseRadar) {
    if (ocupado || !isActive()) return;
    const problem = validarUrlRadar(urlRascunho);
    if (problem) {
      erro = problem;
      erroVinculo = true;
      resetBannerDedupe("vigia-interesses-erro", "assertive");
      draw();
      const urlInput = el.querySelector(
        `[data-focus-key="radar-${item.id}-url"]`,
      ) as HTMLElement | null;
      urlInput?.focus?.();
      return;
    }
    ocupado = true;
    erro = "";
    erroVinculo = false;
    resetBannerDedupe("vigia-interesses-erro", "assertive");
    const url = urlRascunho.trim();
    const target = formatRadarTarget(item.id, url);
    const call = vinculandoWatcherId
      ? opts.onUpdateSource
        ? opts.onUpdateSource(vinculandoWatcherId, item.id, url)
        : VigiaBridge.update(vinculandoWatcherId, target)
      : opts.onAttachSource
        ? opts.onAttachSource(item.id, url)
        : VigiaBridge.add("radar", target, 30);
    // Quem tinha o foco ao salvar: só ele (ou ninguém) recebe o foco de volta depois da gravação.
    const dono = document.activeElement;
    void call.then((r) => {
      ocupado = false;
      if (!isActive()) return;
      const donoAinda =
        !document.activeElement ||
        document.activeElement === document.body ||
        document.activeElement === dono;
      const saved = r.ok && isValidView(r.value);
      if (saved) {
        watchers = r.value.vigias;
        vinculandoId = null;
        vinculandoWatcherId = null;
        urlRascunho = "";
        erroVinculo = false;
      } else {
        erro = !r.ok ? r.error : t("Could not link this source to the radar.");
        erroVinculo = true;
      }
      draw();
      if (saved) {
        attachScope.close(false);
        const savedRow = el.querySelector(
          `[data-interest-id="${item.id}"]`,
        ) as HTMLElement | null;
        const nextControl = savedRow ? getFocusable(savedRow)[0] : null;
        if (donoAinda) nextControl?.focus?.();
      } else if (donoAinda) {
        const urlInput = el.querySelector(
          `[data-focus-key="radar-${item.id}-url"]`,
        ) as HTMLElement | null;
        urlInput?.focus?.();
      }
    });
  }

  function formularioNovo(): HTMLElement {
    const placeholder = t("Topic the radar follows");
    const input = h("input", {
      type: "text",
      class: "hub-input",
      placeholder,
      "aria-label": t("New interest"),
      "data-focus-key": "radar-novo-tema",
      value: rascunho,
    }) as HTMLInputElement;
    input.value = rascunho;
    input.addEventListener("input", () => {
      rascunho = input.value;
    });
    input.addEventListener("keydown", (e: KeyboardEvent) => {
      if (e.key === "Enter") criar();
    });
    const addBtn = button(t("Add"), criar, "", true);
    addBtn.setAttribute("data-focus-key", "radar-novo-enviar");
    return h(
      "div",
      { class: "av-actions radar-novo" },
      h("span", { text: t("New interest") }),
      input,
      addBtn,
    );
  }

  // `slot` é o lugar da confirmação de remoção, dentro da própria linha.
  function botao(
    item: InteresseRadar,
    acao: AcaoInteresse,
    slot: HTMLElement,
  ): HTMLButtonElement {
    const pedeConfirmacao = acao === "remover";
    const kind =
      acao === "aceitar" ? "primary" : pedeConfirmacao ? "danger" : "";
    const b = contextualButton(
      rotuloAcao(acao),
      item.tema,
      () => {
        if (!pedeConfirmacao) {
          agir(item.id, acao);
          return;
        }
        confirm.open({
          message: t(
            "Remove the interest “{name}”? Notices held for it are dropped too.",
            { name: item.tema },
          ),
          trigger: b,
          host: slot,
          onConfirm: () => agir(item.id, acao),
        });
      },
      kind,
      true,
    );
    b.setAttribute("data-focus-key", `radar-${item.id}-${acao}`);
    return b;
  }

  function linha(
    item: InteresseRadar,
    onUrlInput?: (input: HTMLInputElement) => void,
  ): HTMLElement {
    const row = h("div", {
      class: "vg-watcher-row",
      "data-estado": item.estado,
      "data-interest-id": item.id,
    });
    const slot = h("div", { class: "hub-confirm-slot" });
    const partes = [fonteLabel(item.fonte), desdeLabel(item.desdeMs)];
    if (item.estado === "pausado") partes.push(t("Paused"));
    const watcher = vigiaDoInteresse(item, watchers);
    const statusTexto = statusMonitoramentoRadar(item, watcher);
    const botoes: HTMLElement[] = acoesDoInteresse(item).map((acao) =>
      botao(item, acao, slot),
    );
    if (
      (item.estado === "ativo" || item.estado === "sugerido") &&
      corrigindoId !== item.id
    ) {
      const corrigirBtn = contextualButton(
        "Corrigir",
        item.tema,
        () => abrirCorrecao(item),
        "",
        true,
      );
      corrigirBtn.setAttribute("data-focus-key", `radar-${item.id}-corrigir`);
      botoes.unshift(corrigirBtn);
    }
    if (item.estado === "ativo" && vinculandoId !== item.id) {
      if (!watcher) {
        const attachBtn = contextualButton(
          t("Attach source"),
          item.tema,
          () => abrirVinculo(item),
          "",
          true,
        );
        attachBtn.setAttribute("data-focus-key", `radar-${item.id}-attach`);
        botoes.unshift(attachBtn);
      } else {
        const editSourceBtn = contextualButton(
          t("Edit source"),
          item.tema,
          () => abrirVinculo(item, watcher),
          "",
          true,
        );
        editSourceBtn.setAttribute(
          "data-focus-key",
          `radar-${item.id}-edit-source`,
        );
        botoes.unshift(editSourceBtn);
      }
    }
    row.append(
      h("div", { class: "vg-watcher-head" }, h("strong", { text: item.tema })),
      h("div", { class: "hub-note", text: partes.join(" · ") }),
    );
    if (statusTexto) {
      row.append(
        h("div", { class: "hub-note vg-radar-status", text: statusTexto }),
      );
    }
    if (vinculandoId === item.id) {
      const urlInput = h("input", {
        type: "url",
        class: "hub-input vg-radar-url-input",
        placeholder: "https://exemplo.test/pagina",
        "aria-label": contextualLabel(t("Allowed source URL"), item.tema),
        "data-focus-key": `radar-${item.id}-url`,
        value: urlRascunho,
      }) as HTMLInputElement;
      urlInput.value = urlRascunho;
      urlInput.addEventListener("input", () => {
        urlRascunho = urlInput.value;
        if (erroVinculo) {
          erro = "";
          erroVinculo = false;
          resetBannerDedupe("vigia-interesses-erro", "assertive");
          clearFieldError(urlInput, urlErrorId);
          urlErrorBanner?.remove();
          urlErrorBanner = null;
          urlErrorId = null;
        }
      });
      urlInput.addEventListener("keydown", (e: KeyboardEvent) => {
        if (e.key === "Enter") salvarVinculo(item);
      });
      const saveBtn = contextualButton(
        t("Save source"),
        item.tema,
        () => salvarVinculo(item),
        "primary",
        true,
      );
      saveBtn.setAttribute("data-focus-key", `radar-${item.id}-url-save`);
      const cancelBtn = contextualButton(
        t("Cancel"),
        item.tema,
        cancelarVinculo,
        "",
        true,
      );
      cancelBtn.setAttribute("data-focus-key", `radar-${item.id}-url-cancel`);
      const attachRow = h(
        "div",
        { class: "av-actions vg-radar-attach-row" },
        urlInput,
        saveBtn,
        cancelBtn,
      );
      if (attachScope.active) {
        attachScope.rebind(attachRow);
      }
      onUrlInput?.(urlInput);
      row.append(attachRow);
    }
    let corrigirErrBannerLocal: HTMLElement | null = null;
    if (corrigindoId === item.id) {
      const temaField = textInput("Corrigir tema", {
        value: temaRascunho,
        placeholder: "Tema do radar",
        inputClass: "vg-radar-tema-input",
      });
      const temaInput = temaField.input;
      temaInput.value = temaRascunho;
      temaInput.setAttribute("data-focus-key", `radar-${item.id}-tema-input`);
      temaInput.setAttribute(
        "aria-label",
        contextualLabel("Corrigir tema", item.tema),
      );
      temaInput.addEventListener("input", () => {
        temaRascunho = temaInput.value;
        if (erroCorrecao) {
          erroCorrecao = "";
          resetBannerDedupe("vigia-interesses-corrigir-erro", "assertive");
          clearFieldError(temaInput, corrigirErrorId);
          corrigirErrorBanner?.remove();
          corrigirErrorBanner = null;
          corrigirErrorId = null;
        }
      });
      temaInput.addEventListener("keydown", (e: KeyboardEvent) => {
        if (e.key === "Enter") {
          e.preventDefault?.();
          salvarCorrecao(item);
        }
      });
      const saveBtn = contextualButton(
        t("Save"),
        item.tema,
        () => salvarCorrecao(item),
        "primary",
        true,
      );
      saveBtn.setAttribute("data-focus-key", `radar-${item.id}-tema-save`);
      const cancelBtn = contextualButton(
        t("Cancel"),
        item.tema,
        cancelarCorrecao,
        "",
        true,
      );
      cancelBtn.setAttribute("data-focus-key", `radar-${item.id}-tema-cancel`);
      const corrigirRow = h(
        "div",
        {
          class: "av-actions vg-radar-corrigir-row",
          "data-kind": "radar-corrigir",
        },
        temaField.el,
        saveBtn,
        cancelBtn,
      );
      if (corrigirScope.active) {
        corrigirScope.rebind(corrigirRow);
      }
      row.append(corrigirRow);
      if (erroCorrecao) {
        corrigirErrBannerLocal = bindFieldError(temaInput, erroCorrecao, {
          class: "hub-note ac-error",
          dedupeKey: "vigia-interesses-corrigir-erro",
          idPrefix: "radar-corrigir-err",
        });
        corrigirErrorId =
          corrigirErrBannerLocal.id ||
          corrigirErrBannerLocal.getAttribute("id");
        corrigirErrorBanner = corrigirErrBannerLocal;
        row.append(corrigirErrBannerLocal);
      }
    }
    row.append(h("div", { class: "vg-action-btns" }, ...botoes), slot);
    return row;
  }

  function draw() {
    redrawPreservingFocus(el, () => {
      confirm.close(false);
      urlErrorId = null;
      urlErrorBanner = null;
      corrigirErrorId = null;
      corrigirErrorBanner = null;
      if (
        corrigindoId &&
        !(
          lista?.ativos.some(
            (item) => item.id === corrigindoId && item.estado === "ativo",
          ) || lista?.sugeridos.some((item) => item.id === corrigindoId)
        )
      ) {
        corrigindoId = null;
        temaRascunho = "";
        erroCorrecao = "";
        corrigirScope.close(false);
      }
      if (
        vinculandoId &&
        !lista?.ativos.some(
          (item) =>
            item.id === vinculandoId &&
            item.estado === "ativo" &&
            (vinculandoWatcherId
              ? vigiaDoInteresse(item, watchers)?.id === vinculandoWatcherId
              : !vigiaDoInteresse(item, watchers)),
        )
      ) {
        vinculandoId = null;
        vinculandoWatcherId = null;
        urlRascunho = "";
        erroVinculo = false;
        attachScope.close(false);
      }

      let activeUrlInput: HTMLInputElement | null = null;
      const bodyNodes: HTMLElement[] = [];
      const semSugestoesNota =
        "Nenhuma sugestão pendente no momento. Quando um assunto aparecer com frequência nas suas notas, tarefas ou memória confirmada, o Lumen sugere aqui para você aceitar ou recusar.";

      if (lista) {
        if (lista.ativos.length === 0 && lista.sugeridos.length === 0) {
          bodyNodes.push(
            h("div", { class: "hub-note", text: t("No interests yet.") }),
            h("div", {
              class: "hub-note vg-radar-suggestions-note",
              text: semSugestoesNota,
            }),
          );
        } else {
          if (lista.ativos.length > 0) {
            bodyNodes.push(cardHeading(t("Active topics")));
            for (const item of lista.ativos) {
              bodyNodes.push(
                linha(item, (input) => {
                  activeUrlInput = input;
                }),
              );
            }
          }
          if (lista.sugeridos.length > 0) {
            bodyNodes.push(cardHeading(t("Suggested, waiting for you")));
            for (const item of lista.sugeridos) {
              bodyNodes.push(
                linha(item, (input) => {
                  activeUrlInput = input;
                }),
              );
            }
          } else {
            bodyNodes.push(
              h("div", {
                class: "hub-note vg-radar-suggestions-note",
                text: semSugestoesNota,
              }),
            );
          }
        }
      }

      if (vinculandoId && !activeUrlInput) {
        vinculandoId = null;
        erroVinculo = false;
        attachScope.close(false);
      }
      el.append(
        h(
          "div",
          { class: "vg-card-head" },
          sectionHeading(t("Radar interests"), "vg-card-title"),
        ),
        h("div", {
          class: "hub-note",
          text: t(
            "Topics the radar follows in the sources you allowed. A topic Lumen suggests only becomes a notice after you accept it.",
          ),
        }),
        formularioNovo(),
      );
      if (erro) {
        if (erroVinculo && activeUrlInput) {
          const errBanner = bindFieldError(activeUrlInput, erro, {
            class: "hub-note ac-error",
            dedupeKey: "vigia-interesses-erro",
            idPrefix: "radar-url-err",
          });
          urlErrorId = errBanner.id || errBanner.getAttribute("id");
          urlErrorBanner = errBanner;
          el.append(errBanner);
        } else {
          el.append(
            alertBanner({
              class: "hub-note ac-error",
              dedupeKey: "vigia-interesses-erro",
              text: erro,
            }),
          );
        }
      }
      if (bodyNodes.length > 0) {
        el.append(...bodyNodes);
      }
    });
  }

  async function reload() {
    const r = await InteressesBridge.lista();
    if (!isActive()) return;
    aplicar(r);
  }

  function setWatchers(next: Watcher[], redraw = true) {
    watchers = [...next];
    if (
      vinculandoWatcherId &&
      !watchers.some((w) => w.id === vinculandoWatcherId)
    ) {
      vinculandoWatcherId = null;
    }
    if (redraw && lista && isActive()) draw();
  }

  function cleanup() {
    confirm.close(false);
    attachScope.close(false);
    corrigirScope.close(false);
  }

  draw();
  return { el, reload, setWatchers, getLista: () => lista, cleanup };
}

export async function vigiaPage(page: HTMLElement, ctx: HubContext) {
  page.append(
    ctx.hero(
      "vigia",
      t("Summary and watchers"),
      t(
        "A daily summary, watchers that only warn you when something changes and a notice 30 minutes before an appointment. Everything is off until you turn it on; watchers never call a model.",
      ),
      [],
      true,
    ),
  );
  const status = liveBannerSlot({
    class: "hub-note",
    politeness: "polite",
    hideWhenEmpty: true,
  });
  const message = sectionNoticeSlot({ tag: "div" });
  const stateBox = h("div", { class: "hub-state-slot" });
  const pausedBox = h("div");
  const summaryBox = anchor("vigia.summary", h("div", { class: "vg-card" }));
  const beforeBox = h("div", { class: "vg-card" });
  const afterBox = h("div", { class: "vg-card" });
  const listBox = h("div", { class: "vg-card" });
  const addBox = h("div", { class: "vg-card" });
  let view: VigiaView | null = null;
  let interessesLista: ListaInteresses | null = null;
  const interesses = interessesRadarSecao({
    isActive: () => !left,
    onAttachSource: (interestId, url) =>
      VigiaBridge.add(
        "radar",
        formatRadarTarget(interestId, url),
        defaultInterval(view?.defaults, "radar", 30),
      ).then((r) => {
        if (left) return r;
        show(r, { redrawInteresses: false });
        return r;
      }),
    onUpdateSource: (watcherId, interestId, url) =>
      VigiaBridge.update(watcherId, formatRadarTarget(interestId, url)).then(
        (r) => {
          if (left) return r;
          show(r, { redrawInteresses: false });
          return r;
        },
      ),
    onListaChange: (next) => {
      interessesLista = next;
      if (!left && view) {
        drawList(view);
        drawAdd(view);
      }
    },
  });
  const configCol = h(
    "section",
    { class: "vg-config" },
    summaryBox,
    beforeBox,
    afterBox,
    listBox,
    interesses.el,
    addBox,
  );
  const feedCol = h("section", { class: "vg-feed" });
  const layout = h("div", { class: "vg-layout" }, configCol, feedCol);
  layout.hidden = true;
  page.append(status.el, message.el, stateBox, pausedBox, layout);

  let left = false;
  let loading = false;
  let savingEdit = false;
  let addingWatcher = false;
  let savingMcPause = false;
  let viewSeq = 0;
  const deleteConfirm = createInlineConfirmScope();
  // O que o dono está escrevendo no formulário de novo vigia; não se perde ao redesenhar.
  let draft: {
    kind: VigiaKind;
    target: string;
    radarInterestId: string;
    radarUrl: string;
    radarTrecho: string;
    keywords: string;
    urgent: boolean;
    cooldownMin: number;
    interval: number;
  } = {
    kind: "message",
    target: "",
    radarInterestId: "",
    radarUrl: "",
    radarTrecho: "",
    keywords: "",
    urgent: false,
    cooldownMin: 15,
    interval: 5,
  };
  let editingId: string | null = null;
  let editTarget = "";
  let editRadarInterestId = "";
  let editRadarUrl = "";
  let editRadarTrecho = "";
  let editKeywords = "";
  let editUrgent = false;
  let editCooldownMin = 15;

  function activeRadarInterests(): InteresseRadar[] {
    return (interessesLista?.ativos ?? []).filter((i) => i.estado === "ativo");
  }

  function findRadarInterest(id: string): InteresseRadar | null {
    if (!id || !interessesLista) return null;
    for (const item of interessesLista.ativos) {
      if (item.id === id) return item;
    }
    for (const item of interessesLista.sugeridos) {
      if (item.id === id) return item;
    }
    return null;
  }

  function radarTopicTitle(w: Watcher): string | null {
    const parsed = parseRadarTarget(w.targetId || w.target);
    if (!parsed) return null;
    return findRadarInterest(parsed.interestId)?.tema ?? null;
  }

  function radarDisplayUrl(w: Watcher): string {
    const parsed = parseRadarTarget(w.targetId || w.target);
    if (parsed) return parsed.url;
    return w.target && !w.target.includes("|") ? w.target : "";
  }

  function resolveRadarTarget(
    interestId: string,
    url: string,
    emptyInterestsGuidance: boolean,
  ): { target: string; error: null } | { target: null; error: string } {
    if (!interestId.trim()) {
      return {
        target: null,
        error: emptyInterestsGuidance
          ? t(
              "Add an active topic in Radar interests first to link a source here.",
            )
          : t("Choose a radar interest."),
      };
    }
    const urlProblem = validarUrlRadar(url);
    if (urlProblem) {
      return { target: null, error: urlProblem };
    }
    return { target: formatRadarTarget(interestId, url), error: null };
  }
  let checkingId: string | null = null;
  type TestState = {
    busy: boolean;
    preview: VigiaTestPreview | null;
    error: string;
  };
  let addTest: TestState = { busy: false, preview: null, error: "" };
  let addTestSeq = 0;
  let editTest: TestState = { busy: false, preview: null, error: "" };
  let editTestSeq = 0;
  type SampleState = {
    seq: number;
    busy: boolean;
    url: string;
    trecho: string;
    data: RadarAmostra | null;
    error: string;
  };
  const emptySample = (seq = 0): SampleState => ({
    seq,
    busy: false,
    url: "",
    trecho: "",
    data: null,
    error: "",
  });
  const invalidateSample = (
    sample: SampleState,
    url: string,
    trecho: string,
  ): SampleState | null => {
    if (
      (sample.url !== url.trim() || sample.trecho !== trecho.trim()) &&
      (sample.busy || sample.data || sample.error)
    ) {
      return emptySample(sample.seq + 1);
    }
    return null;
  };
  let addSample: SampleState = emptySample();
  let editSample: SampleState = emptySample();
  const editScope = createInlineEditorScope();
  type BriefAlertType = "antes" | "depois" | "resumo" | "vigia";
  const snoozedBriefs = new Map<BriefAlertType, number>();

  function isBriefSnoozed(
    alertType: BriefAlertType,
    nowMs = Date.now(),
  ): boolean {
    const untilMs = snoozedBriefs.get(alertType);
    if (untilMs === undefined) return false;
    if (untilMs <= nowMs) {
      snoozedBriefs.delete(alertType);
      return false;
    }
    return true;
  }

  function applySnoozedBriefs(
    map: Partial<Record<BriefAlertType, number>> | null | undefined,
    nowMs = Date.now(),
  ) {
    if (!map || typeof map !== "object") return;
    snoozedBriefs.clear();
    for (const key of ["antes", "depois", "resumo", "vigia"] as const) {
      const untilMs = map[key];
      if (typeof untilMs === "number" && untilMs > nowMs) {
        snoozedBriefs.set(key, untilMs);
      }
    }
  }

  function resetTestBannerDedupe(scope: string) {
    resetBannerDedupe(`${scope}:busy`, "polite");
    resetBannerDedupe(`${scope}:result`, "polite");
    resetBannerDedupe(`${scope}:error`, "assertive");
  }

  function show(
    result: VigiaResult<VigiaView>,
    opts: { redrawInteresses?: boolean } = {},
  ) {
    if (left) return;
    message.clear();
    if (!result.ok || !isValidView(result.value)) {
      status.clear();
      const errText = !result.ok ? result.error : "";
      if (!view) {
        editScope.close(false);
        layout.hidden = true;
        // focus-guard: allow (initial load error state)
        clear(summaryBox);
        // focus-guard: allow (initial load error state)
        clear(beforeBox);
        // focus-guard: allow (initial load error state)
        clear(afterBox);
        // focus-guard: allow (initial load error state)
        clear(listBox);
        // focus-guard: allow (initial load error state)
        clear(addBox);
        // focus-guard: allow (initial load error state)
        clear(feedCol);
        // focus-guard: allow (non-interactive status slot)
        clear(stateBox);
        stateBox.append(
          errorState(
            "Não foi possível carregar os vigias",
            errText ||
              "Não foi possível carregar o resumo e os vigias agora. Tente novamente em instantes.",
            () => reload(),
            "Tentar de novo",
          ),
        );
      } else {
        message.show(errText || "Não foi possível carregar os vigias", {
          force: true,
        });
      }
      return;
    }
    // focus-guard: allow (non-interactive status slot)
    clear(stateBox);
    view = result.value;
    applySnoozedBriefs(view.snoozedBriefs);
    interesses.setWatchers(view.vigias, opts.redrawInteresses ?? true);
    layout.hidden = false;
    if (editingId && !view.vigias.some((w) => w.id === editingId)) {
      resetTestBannerDedupe(`vigia-test-edit:${editingId}`);
      editingId = null;
      editTarget = "";
      editRadarInterestId = "";
      editRadarUrl = "";
      editRadarTrecho = "";
      editKeywords = "";
      editUrgent = false;
      editCooldownMin = 15;
      editTestSeq += 1;
      editTest = { busy: false, preview: null, error: "" };
      editSample = emptySample(editSample.seq + 1);
      editScope.close(false);
    }
    recordUnseenBriefs(view);
    draw();
  }

  function startEdit(w: Watcher) {
    message.clear();
    if (editingId) {
      resetTestBannerDedupe(`vigia-test-edit:${editingId}`);
    }
    resetTestBannerDedupe(`vigia-test-edit:${w.id}`);
    editingId = w.id;
    if (w.kind === "radar") {
      const parsed = parseRadarTarget(w.targetId || w.target);
      editRadarInterestId = parsed?.interestId ?? "";
      editRadarUrl = parsed?.url ?? radarDisplayUrl(w);
      editRadarTrecho = w.radarTrecho ?? "";
      editTarget = "";
      editKeywords = "";
      editUrgent = false;
      editCooldownMin = 15;
    } else if (w.kind === "groupKeyword") {
      editTarget = w.targetId || w.target;
      editKeywords = (w.keywords ?? []).join(", ");
      editUrgent = Boolean(w.urgent);
      editCooldownMin = w.cooldownMin && w.cooldownMin > 0 ? w.cooldownMin : 15;
      editRadarInterestId = "";
      editRadarUrl = "";
      editRadarTrecho = "";
    } else {
      editTarget = w.targetId || w.target;
      editRadarInterestId = "";
      editRadarUrl = "";
      editRadarTrecho = "";
      editKeywords = "";
      editUrgent = false;
      editCooldownMin = 15;
    }
    editTestSeq += 1;
    editTest = { busy: false, preview: null, error: "" };
    editSample = emptySample(editSample.seq + 1);
    draw();
    const editRow = listBox.querySelector(".vg-edit-row") as HTMLElement | null;
    if (editRow) {
      editScope.open({
        container: editRow,
        triggerFocusKey: `vigia-${w.id}-edit`,
        focusRoot: listBox,
        onEscape: cancelEdit,
      });
    }
  }

  function cancelEdit() {
    message.clear();
    if (editingId) {
      resetTestBannerDedupe(`vigia-test-edit:${editingId}`);
    }
    editingId = null;
    editTarget = "";
    editRadarInterestId = "";
    editRadarUrl = "";
    editRadarTrecho = "";
    editKeywords = "";
    editUrgent = false;
    editCooldownMin = 15;
    editTestSeq += 1;
    editTest = { busy: false, preview: null, error: "" };
    editSample = emptySample(editSample.seq + 1);
    draw();
    editScope.close(true);
  }

  function saveEdit(w: Watcher) {
    if (savingEdit || left) return;
    let composedTarget = editTarget.trim();
    if (w.kind === "radar") {
      const resolved = resolveRadarTarget(
        editRadarInterestId,
        editRadarUrl,
        false,
      );
      if (resolved.error !== null) {
        const focusKey = !editRadarInterestId.trim()
          ? `vigia-${w.id}-edit-radar-interest`
          : `vigia-${w.id}-edit-radar-url`;
        const targetControl = listBox.querySelector(
          `[data-focus-key="${focusKey}"]`,
        ) as HTMLElement | null;
        message.show(resolved.error, {
          force: true,
          controls: targetControl ? [targetControl] : undefined,
          clearOnInput: true,
          focusFirst: true,
        });
        return;
      }
      composedTarget = resolved.target;
    } else {
      const problem = targetError(w.kind, editTarget);
      if (problem) {
        const targetControl = listBox.querySelector(
          `[data-focus-key="vigia-${w.id}-edit-target"]`,
        ) as HTMLElement | null;
        message.show(problem, {
          force: true,
          controls: targetControl ? [targetControl] : undefined,
          clearOnInput: true,
          focusFirst: true,
        });
        return;
      }
    }
    let updateOptions:
      | {
          keywords?: string[];
          urgent?: boolean;
          cooldownMin?: number;
          radarTrecho?: string;
        }
      | undefined;
    if (w.kind === "groupKeyword") {
      const parsed = parseKeywords(editKeywords);
      if (parsed.error !== null) {
        const kwControl = listBox.querySelector(
          `[data-focus-key="vigia-${w.id}-edit-keywords"]`,
        ) as HTMLElement | null;
        message.show(parsed.error, {
          force: true,
          controls: kwControl ? [kwControl] : undefined,
          clearOnInput: true,
          focusFirst: true,
        });
        return;
      }
      updateOptions = {
        keywords: parsed.keywords,
        urgent: editUrgent,
        cooldownMin: clampInterval(
          editCooldownMin,
          view?.minInterval ?? 1,
          view?.maxInterval ?? 1440,
        ),
      };
    } else if (w.kind === "radar") {
      const origTrecho = (w.radarTrecho ?? "").trim();
      const nextTrecho = editRadarTrecho.trim();
      if (nextTrecho !== origTrecho) {
        updateOptions = { radarTrecho: nextTrecho };
      }
    }
    savingEdit = true;
    message.clear();
    if (view) drawList(view);
    void VigiaBridge.update(w.id, composedTarget, updateOptions).then((r) => {
      savingEdit = false;
      if (left) return;
      const saved = r.ok && isValidView(r.value);
      if (saved) {
        resetTestBannerDedupe(`vigia-test-edit:${w.id}`);
        editingId = null;
        editTarget = "";
        editRadarInterestId = "";
        editRadarUrl = "";
        editRadarTrecho = "";
        editKeywords = "";
        editUrgent = false;
        editCooldownMin = 15;
        editTestSeq += 1;
        editTest = { busy: false, preview: null, error: "" };
        editSample = emptySample(editSample.seq + 1);
      }
      show(r);
      if (!saved && view) drawList(view);
      if (saved) editScope.close(true);
    });
  }

  function renderRadarSample(
    state: SampleState,
    dedupeScope: string,
  ): HTMLElement | null {
    if (!state.busy && !state.data && !state.error) return null;
    const box = h("div", {
      class: state.error ? "vg-radar-sample vg-test-error" : "vg-radar-sample",
    });
    if (state.busy) {
      box.append(
        statusBanner({
          class: "hub-note",
          dedupeKey: `${dedupeScope}:busy`,
          text: "Lendo amostra…",
        }),
      );
      return box;
    }
    if (state.error) {
      box.append(
        alertBanner({
          class: "vg-test-error-text",
          dedupeKey: `${dedupeScope}:error`,
          text: state.error,
        }),
      );
      return box;
    }
    const data = state.data;
    if (!data) return null;
    if (data.motivo) {
      box.append(
        statusBanner({
          class: "hub-note",
          dedupeKey: `${dedupeScope}:motivo`,
          text: data.motivo,
        }),
      );
      return box;
    }
    if (data.isolado) {
      box.append(
        statusBanner({
          class: "hub-note",
          dedupeKey: `${dedupeScope}:isolado`,
          text: "Lido sem a sua conta",
        }),
      );
    }
    box.append(
      h("pre", {
        class: "vg-radar-sample-text",
        text: data.amostra || "Nenhum texto encontrado na página.",
      }),
    );
    return box;
  }

  function runRadarSample(opts: {
    getUrl: () => string;
    getTrecho: () => string;
    getState: () => SampleState;
    setState: (next: SampleState) => void;
    redraw: () => void;
    urlFocusKey: string;
    rootEl: HTMLElement;
    dedupeScope: string;
  }) {
    const url = opts.getUrl().trim();
    const trecho = opts.getTrecho().trim();
    const prev = opts.getState();
    if (prev.busy && prev.url === url && prev.trecho === trecho) return;
    resetBannerDedupe(`${opts.dedupeScope}:busy`, "polite");
    resetBannerDedupe(`${opts.dedupeScope}:error`, "assertive");
    resetBannerDedupe(`${opts.dedupeScope}:motivo`, "polite");
    resetBannerDedupe(`${opts.dedupeScope}:isolado`, "polite");
    const problem = validarUrlRadar(url);
    if (problem) {
      opts.setState({
        seq: prev.seq + 1,
        busy: false,
        url,
        trecho,
        data: null,
        error: problem,
      });
      opts.redraw();
      const urlInput = opts.rootEl.querySelector(
        `[data-focus-key="${opts.urlFocusKey}"]`,
      ) as HTMLElement | null;
      urlInput?.focus?.();
      return;
    }
    const seq = prev.seq + 1;
    opts.setState({
      seq,
      busy: true,
      url,
      trecho,
      data: null,
      error: "",
    });
    opts.redraw();
    void VigiaBridge.radarAmostra(url, trecho || null).then((r) => {
      if (left) return;
      const cur = opts.getState();
      // Descarta resposta atrasada de outra leitura ou de URL/trecho antigos.
      if (
        cur.seq !== seq ||
        opts.getUrl().trim() !== url ||
        opts.getTrecho().trim() !== trecho
      ) {
        return;
      }
      if (r.ok && r.value) {
        opts.setState({
          seq,
          busy: false,
          url,
          trecho,
          data: r.value,
          error: "",
        });
      } else {
        opts.setState({
          seq,
          busy: false,
          url,
          trecho,
          data: null,
          error: !r.ok ? r.error : "Não foi possível ler uma amostra agora.",
        });
      }
      opts.redraw();
    });
  }

  function runDraftTest() {
    if (addTest.busy) return;
    resetTestBannerDedupe("vigia-test-add");
    let target = draft.target.trim();
    if (draft.kind === "radar") {
      const resolved = resolveRadarTarget(
        draft.radarInterestId,
        draft.radarUrl,
        activeRadarInterests().length === 0,
      );
      if (resolved.error !== null) {
        addTest = { busy: false, preview: null, error: resolved.error };
        if (view) drawAdd(view);
        return;
      }
      target = resolved.target;
    } else {
      const problem = needsTarget(draft.kind)
        ? targetError(draft.kind, draft.target)
        : null;
      if (problem) {
        addTest = { busy: false, preview: null, error: problem };
        if (view) drawAdd(view);
        return;
      }
    }
    let groupTestOptions:
      | { keywords?: string[]; cooldownMin?: number }
      | undefined;
    if (draft.kind === "groupKeyword") {
      const parsed = parseKeywords(draft.keywords);
      if (parsed.error !== null) {
        addTest = { busy: false, preview: null, error: parsed.error };
        if (view) drawAdd(view);
        return;
      }
      groupTestOptions = {
        keywords: parsed.keywords,
        cooldownMin: clampInterval(
          draft.cooldownMin,
          view?.minInterval ?? 1,
          view?.maxInterval ?? 1440,
        ),
      };
    }
    const seq = ++addTestSeq;
    addTest = { busy: true, preview: null, error: "" };
    if (view) drawAdd(view);
    void VigiaBridge.test(draft.kind, target, groupTestOptions).then((r) => {
      if (left || seq !== addTestSeq) return;
      if (r.ok && r.value) {
        addTest = { busy: false, preview: r.value, error: "" };
      } else {
        addTest = {
          busy: false,
          preview: null,
          error: !r.ok ? r.error : "Não foi possível simular este vigia agora.",
        };
      }
      if (view) drawAdd(view);
    });
  }

  function runEditTest(w: Watcher) {
    if (editTest.busy) return;
    resetTestBannerDedupe(`vigia-test-edit:${w.id}`);
    let target = editTarget.trim();
    if (w.kind === "radar") {
      const resolved = resolveRadarTarget(
        editRadarInterestId,
        editRadarUrl,
        false,
      );
      if (resolved.error !== null) {
        editTest = { busy: false, preview: null, error: resolved.error };
        if (view) drawList(view);
        return;
      }
      target = resolved.target;
    } else {
      const problem = needsTarget(w.kind)
        ? targetError(w.kind, editTarget)
        : null;
      if (problem) {
        editTest = { busy: false, preview: null, error: problem };
        if (view) drawList(view);
        return;
      }
    }
    let groupTestOptions:
      | { keywords?: string[]; cooldownMin?: number }
      | undefined;
    if (w.kind === "groupKeyword") {
      const parsed = parseKeywords(editKeywords);
      if (parsed.error !== null) {
        editTest = { busy: false, preview: null, error: parsed.error };
        if (view) drawList(view);
        return;
      }
      groupTestOptions = {
        keywords: parsed.keywords,
        cooldownMin: clampInterval(
          editCooldownMin,
          view?.minInterval ?? 1,
          view?.maxInterval ?? 1440,
        ),
      };
    }
    const seq = ++editTestSeq;
    editTest = { busy: true, preview: null, error: "" };
    if (view) drawList(view);
    void VigiaBridge.test(w.kind, target, groupTestOptions).then((r) => {
      if (left || seq !== editTestSeq || editingId !== w.id) return;
      if (r.ok && r.value) {
        editTest = { busy: false, preview: r.value, error: "" };
      } else {
        editTest = {
          busy: false,
          preview: null,
          error: !r.ok ? r.error : "Não foi possível simular este vigia agora.",
        };
      }
      if (view) drawList(view);
    });
  }

  function renderTestPreview(
    state: TestState,
    dedupeScope: string,
  ): HTMLElement | null {
    if (!state.busy && !state.preview && !state.error) return null;
    const panel = h("div", {
      class: state.error ? "vg-test-preview vg-test-error" : "vg-test-preview",
    });
    if (state.busy) {
      panel.append(
        statusBanner({
          class: "hub-note",
          dedupeKey: `${dedupeScope}:busy`,
          text: "Simulando últimos 7 dias em modo somente leitura…",
        }),
      );
      return panel;
    }
    if (state.error) {
      panel.append(
        alertBanner({
          class: "vg-test-error-text",
          dedupeKey: `${dedupeScope}:error`,
          text: state.error,
        }),
        h("div", {
          class: "hub-note vg-test-footer",
          text: "Simulação somente leitura — nenhuma alteração foi salva.",
        }),
      );
      return panel;
    }
    const preview = state.preview;
    if (!preview) return null;
    panel.append(
      statusBanner(
        {
          class: "vg-test-head",
          dedupeKey: `${dedupeScope}:result`,
        },
        h("strong", {
          class:
            preview.total > 0
              ? "vg-test-summary vg-tabular vg-test-has-hits"
              : "vg-test-summary vg-tabular",
          text: testPreviewSummary(preview.total, preview.windowDays),
        }),
      ),
    );
    if (preview.items.length > 0) {
      const list = h("ul", { class: "vg-test-list vg-tabular" });
      for (const item of preview.items) {
        const li = h("li", { class: "vg-test-item" });
        if (item.atMs > 0) {
          li.append(
            h("span", { class: "vg-test-time", text: clock(item.atMs) }),
          );
        }
        if (preview.kind === "ci") {
          if (item.sha) {
            li.append(h("code", { class: "vg-test-sha", text: item.sha }));
          }
          if (item.workflow) {
            li.append(
              h("span", { class: "vg-test-workflow", text: item.workflow }),
            );
          }
          if (!item.sha && !item.workflow) {
            li.append(
              h("span", {
                class: "vg-test-detail",
                text: testPreviewItemDetail(preview.kind, item),
              }),
            );
          }
        } else {
          li.append(
            h("span", {
              class: "vg-test-detail",
              text: testPreviewItemDetail(preview.kind, item),
            }),
          );
        }
        list.append(li);
      }
      panel.append(list);
      if (preview.total > preview.items.length) {
        panel.append(
          h("div", {
            class: "hub-note vg-tabular",
            text: `Exibindo os ${preview.items.length} eventos mais recentes de ${preview.total}.`,
          }),
        );
      }
    }
    if (preview.note) {
      panel.append(h("div", { class: "hub-note", text: preview.note }));
    }
    panel.append(
      h("div", {
        class: "hub-note vg-test-footer",
        text: "Simulação somente leitura — nada foi salvo nem enviado.",
      }),
    );
    return panel;
  }

  function checkNow(id: string) {
    if (checkingId === id) return;
    checkingId = id;
    message.clear();
    draw();
    void VigiaBridge.checkNow(id).then((r) => {
      if (checkingId === id) checkingId = null;
      show(r);
      if (!r.ok || !isValidView(r.value)) draw();
    });
  }

  function numberInput(
    value: number,
    min: number,
    max: number,
    label: string,
    onChange: (n: number) => void,
  ): HTMLInputElement {
    const input = h("input", {
      type: "number",
      class: "hub-input vg-num",
      min: String(min),
      max: String(max),
      value: String(value),
      "aria-label": label,
    }) as HTMLInputElement;
    input.addEventListener("change", () => onChange(Number(input.value)));
    return input;
  }

  function drawSummary(v: VigiaView) {
    redrawPreservingFocus(summaryBox, () => {
      let hour = v.summaryHour;
      let minute = v.summaryMin;
      const save = (on: boolean) =>
        void VigiaBridge.setSummary(on, hour, minute).then(show);
      const mcPausado = Boolean(v.mcResumoPausado);
      const mc = v.mcResumo ?? null;
      const toggleMcResumo = () => {
        if (!view || savingMcPause || left) return;
        const prev = Boolean(view.mcResumoPausado);
        const prevMc = view.mcResumo ?? null;
        const next = !prev;
        const seq = ++viewSeq;
        savingMcPause = true;
        view = {
          ...view,
          mcResumoPausado: next,
          mcResumo: prevMc ? { ...prevMc, pausado: next } : null,
        };
        drawSummary(view);
        void VigiaBridge.setMcResumoPausado(next).then((res) => {
          savingMcPause = false;
          if (left || seq !== viewSeq) return;
          if (!res.ok || !isValidView(res.value)) {
            if (view) {
              view = {
                ...view,
                mcResumoPausado: prev,
                mcResumo: prevMc,
              };
              drawSummary(view);
            }
            message.show(
              (!res.ok && res.error) || t("Could not save pause setting."),
              { force: true },
            );
            return;
          }
          show(res);
          announce(
            res.value.mcResumoPausado
              ? t("GitHub and technical board summary paused.")
              : t("GitHub and technical board summary resumed."),
            { politeness: "polite" },
          );
        });
      };
      const timeInput = h("input", {
        type: "time",
        class: "hub-input",
        "aria-label": t("Summary hour"),
      }) as HTMLInputElement;
      timeInput.value = timeLabel(hour, minute);
      timeInput.addEventListener("change", () => {
        // Campo apagado: volta ao horário que está valendo.
        if (!timeInput.value) {
          timeInput.value = timeLabel(hour, minute);
          return;
        }
        [hour, minute] = timeInput.value.split(":").map(Number);
        if (v.summaryOn) save(true);
      });
      summaryBox.append(
        h(
          "div",
          { class: "vg-card-head" },
          sectionHeading(t("Daily summary"), "vg-card-title"),
          toggle(v.summaryOn, (on) => save(on), t("Daily summary")),
        ),
        h("div", {
          class: "hub-note",
          text: t(
            "Counts of what needs you: conversations, tasks, appointments, e-mails, Orbit, quota, CI and local builds. If the computer was off, it goes out the first time Lumen opens after the chosen time.",
          ),
        }),
        h(
          "div",
          { class: "av-actions vg-summary-controls" },
          h("span", { text: t("Send the summary every day at") }),
          timeInput,
          button(
            t("Send the summary now"),
            () => void VigiaBridge.summaryNow().then(show),
            "primary",
            true,
          ),
        ),
        h("div", {
          class: "hub-note",
          text: v.ownChat
            ? t("It goes to the island and to the “Message yourself” chat.")
            : t(
                "WhatsApp self-chat is off. Summaries and briefs appear here in the Hub.",
              ),
        }),
        h("div", {
          class: "hub-note",
          text: t(
            "Quiet hours and the grouping of notices are the ones on the Notices page.",
          ),
        }),
      );
      if (v.recent.length > 0) {
        summaryBox.append(
          h(
            "details",
            { class: "vg-history" },
            h("summary", { class: "hub-note", text: "Últimos envios" }),
            ...v.recent.map(historyLine),
          ),
        );
      }
      const mcBlock = h("div", { class: "vg-mc-resumo" });
      const mcPauseBtn = button(
        mcPausado ? t("Resume") : t("Pause"),
        toggleMcResumo,
        "",
        true,
      );
      mcPauseBtn.setAttribute("data-focus-key", "vigia-mc-resumo-pause");
      if (savingMcPause) {
        mcPauseBtn.setAttribute("aria-busy", "true");
        mcPauseBtn.setAttribute("aria-disabled", "true");
      }
      mcBlock.append(
        h(
          "div",
          { class: "vg-card-head" },
          h("h3", {
            class: "vg-brief-subhead vg-mc-title",
            text: t("GitHub and technical board"),
          }),
          mcPauseBtn,
        ),
        h("div", {
          class: "hub-note",
          text: t("Source: local GitHub and technical board reading (no AI)."),
        }),
      );
      const countRow = (label: string, value: string, danger = false) =>
        h(
          "div",
          { class: "vg-count-row" },
          h("span", { class: "vg-count-label", text: label }),
          h("span", {
            class: danger ? "vg-count-val vg-val-danger" : "vg-count-val",
            text: value,
          }),
        );
      if (mcPausado) {
        mcBlock.append(
          statusBanner({
            class: "hub-note vg-mc-state",
            silent: true,
            text: t("GitHub and technical board summary paused."),
          }),
        );
      } else if (mc) {
        const hasGithubReading =
          mc.lidoEmMs !== null && mc.lidoEmMs !== undefined;
        mcBlock.append(
          h("h4", {
            class: "vg-brief-subhead vg-tabular",
            text: mc.lidoEmMs
              ? `${t("Facts")} · GitHub ${shortClock(mc.lidoEmMs)}`
              : t("Facts"),
          }),
        );
        if (!hasGithubReading) {
          mcBlock.append(
            h("div", {
              class: "hub-note vg-mc-state",
              text: t("GitHub: no reading yet."),
            }),
          );
        } else {
          const githubGrid = h("div", {
            class: "vg-counts-grid vg-mc-grid vg-tabular",
          });
          githubGrid.append(
            countRow(
              t("Open PRs"),
              `${countValue(mc.prsAbertas)}${mc.abertasParcial ? "+" : ""}`,
            ),
            countRow(t("Recently merged PRs"), countValue(mc.prsIntegradas)),
            countRow(t("Recently closed PRs"), countValue(mc.prsFechadas)),
            countRow(
              t("Failing checks"),
              countValue(mc.ciFalho),
              (mc.ciFalho ?? 0) > 0,
            ),
            countRow(
              t("Conflicts"),
              countValue(mc.conflitos),
              (mc.conflitos ?? 0) > 0,
            ),
            countRow(t("Pending review"), countValue(mc.revisaoPendente)),
            countRow(
              t("Changes requested"),
              countValue(mc.mudancasPedidas),
              (mc.mudancasPedidas ?? 0) > 0,
            ),
          );
          mcBlock.append(githubGrid);
        }
        const boardGrid = h("div", {
          class: "vg-counts-grid vg-mc-grid vg-mc-board-grid vg-tabular",
        });
        boardGrid.append(
          countRow(t("Board tasks"), countValue(mc.tarefasTotal)),
          countRow(t("Completed tasks"), countValue(mc.tarefasConcluidas)),
          countRow(
            t("Blocked tasks"),
            countValue(mc.tarefasBloqueadas),
            (mc.tarefasBloqueadas ?? 0) > 0,
          ),
        );
        mcBlock.append(boardGrid);
        const sugs = mc.sugestoes ?? [];
        mcBlock.append(
          h("h4", { class: "vg-brief-subhead", text: t("Suggestions") }),
        );
        if (sugs.length === 0) {
          mcBlock.append(
            h("div", {
              class: "hub-note",
              text: t("No suggestions right now."),
            }),
          );
        } else {
          const sugUl = h("ul", { class: "vg-mc-suggestions" });
          for (const s of sugs) {
            sugUl.append(h("li", { text: s }));
          }
          mcBlock.append(sugUl);
        }
      } else {
        mcBlock.append(
          h("div", {
            class: "hub-note vg-mc-state",
            text: t("GitHub: no reading yet."),
          }),
        );
      }
      summaryBox.append(mcBlock);
    });
  }

  function drawBefore(v: VigiaView) {
    redrawPreservingFocus(beforeBox, () => {
      beforeBox.append(
        h(
          "div",
          { class: "vg-card-head" },
          sectionHeading(t("Notice before an appointment"), "vg-card-title"),
          toggle(
            v.beforeOn,
            (on) => void VigiaBridge.setBefore(on).then(show),
            t("Notice before an appointment"),
          ),
        ),
        h("div", {
          class: "hub-note",
          text: t(
            "30 minutes before an event on your agenda, Lumen sends the latest messages with the person, the linked tasks and the open promises. It is the one notice that goes out at once, outside the quiet hours.",
          ),
        }),
      );
    });
  }

  function drawAfter(v: VigiaView) {
    redrawPreservingFocus(afterBox, () => {
      afterBox.append(
        h(
          "div",
          { class: "vg-card-head" },
          sectionHeading("Acompanhamento pós-reunião", "vg-card-title"),
          toggle(
            Boolean(v.afterOn),
            (on) => void VigiaBridge.setAfter(on).then(show),
            "Acompanhamento pós-reunião",
          ),
        ),
        h("div", {
          class: "hub-note",
          text: "Quando uma reunião da agenda termina, o Lumen cruza notas prontas, conversas do WhatsApp e e-mails pessoais e prepara tarefas e rascunhos em Esperando você — sem IA e sem enviar nada sozinho.",
        }),
      );
    });
  }

  function historyLine(entry: HistEntry): HTMLElement {
    return h("div", {
      class: "hub-note vg-tabular",
      text: `${clock(entry.atMs)} · ${resultLabel(entry.result)}`,
    });
  }

  function watcherCard(w: Watcher): HTMLElement {
    const title = kindLabel(w.kind);
    const radarTitle = w.kind === "radar" ? radarTopicTitle(w) : null;
    const radarUrl = w.kind === "radar" ? radarDisplayUrl(w) : "";
    const displayTarget =
      w.kind === "radar"
        ? radarTitle && radarUrl
          ? `${radarTitle} · ${radarUrl}`
          : radarUrl || radarTitle || ""
        : w.target;
    const context = displayTarget ? `${title} (${displayTarget})` : title;
    const interval = numberInput(
      w.intervalMin,
      view?.minInterval ?? 1,
      view?.maxInterval ?? 1440,
      contextualLabel(t("Interval in minutes"), context),
      (n) => {
        void VigiaBridge.setInterval(
          w.id,
          clampInterval(n, view?.minInterval, view?.maxInterval),
        ).then(show);
      },
    );
    const { el: card, heading } = assistantCard(title, {
      className: "vg-watcher-row",
      headingClassName: "av-title",
      attrs: {
        "data-kind": w.kind,
        "data-state": w.enabled ? "on" : "off",
      },
    });
    const head = h(
      "div",
      { class: "vg-watcher-head" },
      heading,
      toggle(
        w.enabled,
        (on) => void VigiaBridge.setEnabled(w.id, on).then(show),
        context,
      ),
    );
    card.append(head);
    const isEditing = editingId === w.id && needsTarget(w.kind);
    if (isEditing) {
      const editRow = h("div", { class: "vg-edit-row" });
      if (w.kind === "message") {
        const chats = view?.chats ?? [];
        const options: [string, string][] = [
          ["", t("Choose the conversation")],
          ...chats.map((c): [string, string] => [c.chatId, c.name]),
        ];
        if (editTarget && !chats.some((c) => c.chatId === editTarget)) {
          options.push([editTarget, w.target || editTarget]);
        }
        const chatSelect = select(
          options,
          editTarget,
          (id) => {
            editTarget = id;
            message.clearControl(chatSelect, { clearSlotIfEmpty: true });
          },
          contextualLabel(t("Conversation"), context),
        );
        chatSelect.setAttribute("data-focus-key", `vigia-${w.id}-edit-target`);
        editRow.append(chatSelect);
      } else if (w.kind === "groupKeyword") {
        const groups = (view?.chats ?? []).filter((c) => c.isGroup);
        const options: [string, string][] = [
          ["", t("Choose the group")],
          ...groups.map((c): [string, string] => [c.chatId, c.name]),
        ];
        if (editTarget && !groups.some((c) => c.chatId === editTarget)) {
          options.push([editTarget, w.target || editTarget]);
        }
        const groupSelect = select(
          options,
          editTarget,
          (id) => {
            editTarget = id;
            message.clearControl(groupSelect, { clearSlotIfEmpty: true });
          },
          contextualLabel(t("WhatsApp group"), context),
        );
        groupSelect.setAttribute("data-focus-key", `vigia-${w.id}-edit-target`);
        const kwInput = h("input", {
          type: "text",
          class: "hub-input vg-edit-input",
          "data-focus-key": `vigia-${w.id}-edit-keywords`,
          placeholder: t("Keywords separated by commas (up to 10)"),
          "aria-label": contextualLabel(
            t("Keywords separated by commas (up to 10)"),
            context,
          ),
          value: editKeywords,
        }) as HTMLInputElement;
        kwInput.value = editKeywords;
        kwInput.addEventListener("input", () => {
          editKeywords = kwInput.value;
          message.clearControl(kwInput, { clearSlotIfEmpty: true });
        });
        kwInput.addEventListener("keydown", (e: KeyboardEvent) => {
          if (e.key === "Enter") saveEdit(w);
        });
        const minInterval = view?.minInterval ?? 1;
        const maxInterval = view?.maxInterval ?? 1440;
        const cdInput = h("input", {
          type: "number",
          class: "hub-input vg-num",
          min: String(minInterval),
          max: String(maxInterval),
          "data-focus-key": `vigia-${w.id}-edit-cooldown`,
          "aria-label": contextualLabel(
            t("Wait between alerts (minutes)"),
            context,
          ),
          value: String(editCooldownMin),
        }) as HTMLInputElement;
        cdInput.value = String(editCooldownMin);
        const updateCooldown = () => {
          const raw = cdInput.value.trim();
          if (raw === "") return;
          const parsed = Number(raw);
          if (!Number.isFinite(parsed)) return;
          editCooldownMin = clampInterval(parsed, minInterval, maxInterval);
        };
        const restoreEmptyCooldown = () => {
          if (cdInput.value.trim() === "") {
            cdInput.value = String(editCooldownMin);
          }
        };
        cdInput.addEventListener("input", updateCooldown);
        cdInput.addEventListener("change", () => {
          updateCooldown();
          restoreEmptyCooldown();
        });
        cdInput.addEventListener("blur", restoreEmptyCooldown);
        const urgentToggle = toggle(
          editUrgent,
          (on) => {
            editUrgent = on;
          },
          contextualLabel(t("Urgent (skip grouping)"), context),
        );
        urgentToggle.setAttribute(
          "data-focus-key",
          `vigia-${w.id}-edit-urgent`,
        );
        const urgentRow = h(
          "label",
          { class: "vg-urgent-row" },
          urgentToggle,
          h("span", { class: "hub-note", text: t("Urgent (skip grouping)") }),
        );
        editRow.append(
          groupSelect,
          kwInput,
          h("label", {
            class: "hub-note",
            text: t("Wait between alerts (minutes)"),
          }),
          cdInput,
          urgentRow,
        );
      } else if (w.kind === "radar") {
        const active = activeRadarInterests();
        const options: [string, string][] = [
          ["", t("Choose a radar interest")],
          ...active.map((item): [string, string] => [item.id, item.tema]),
        ];
        if (
          editRadarInterestId &&
          !active.some((item) => item.id === editRadarInterestId)
        ) {
          const existing = findRadarInterest(editRadarInterestId);
          const fallbackLabel = existing
            ? existing.estado === "pausado"
              ? `${existing.tema} (${t("Paused")})`
              : existing.tema
            : t("Removed topic");
          options.push([editRadarInterestId, fallbackLabel]);
        }
        const interestSelect = select(
          options,
          editRadarInterestId,
          (id) => {
            editRadarInterestId = id;
            message.clearControl(interestSelect, { clearSlotIfEmpty: true });
          },
          contextualLabel(t("Radar interest"), context),
        );
        interestSelect.setAttribute(
          "data-focus-key",
          `vigia-${w.id}-edit-radar-interest`,
        );
        const urlInput = h("input", {
          type: "url",
          class: "hub-input vg-edit-input",
          placeholder: "https://exemplo.test/pagina",
          "aria-label": contextualLabel(t("Allowed source URL"), context),
          "data-focus-key": `vigia-${w.id}-edit-radar-url`,
          value: editRadarUrl,
        }) as HTMLInputElement;
        urlInput.value = editRadarUrl;
        urlInput.addEventListener("input", () => {
          editRadarUrl = urlInput.value;
          const next = invalidateSample(
            editSample,
            editRadarUrl,
            editRadarTrecho,
          );
          if (next) {
            editSample = next;
            if (view) drawList(view);
          }
        });
        urlInput.addEventListener("keydown", (e: KeyboardEvent) => {
          if (e.key === "Enter") saveEdit(w);
        });
        const trechoField = textInput("Trecho da página", {
          placeholder: "Opcional: palavra ou linha para comparar",
          value: editRadarTrecho,
          onInput: (val) => {
            editRadarTrecho = val;
            const next = invalidateSample(
              editSample,
              editRadarUrl,
              editRadarTrecho,
            );
            if (next) {
              editSample = next;
              if (view) drawList(view);
            }
          },
        });
        trechoField.input.setAttribute(
          "data-focus-key",
          `vigia-${w.id}-edit-radar-trecho`,
        );
        trechoField.input.addEventListener("keydown", (e: KeyboardEvent) => {
          if (e.key === "Enter") saveEdit(w);
        });
        const sampleBtn = contextualButton(
          "Ver amostra",
          context,
          () =>
            runRadarSample({
              getUrl: () => editRadarUrl,
              getTrecho: () => editRadarTrecho,
              getState: () => editSample,
              setState: (next) => {
                editSample = next;
              },
              redraw: () => {
                if (view) drawList(view);
              },
              urlFocusKey: `vigia-${w.id}-edit-radar-url`,
              rootEl: listBox,
              dedupeScope: `vigia-sample-edit:${w.id}`,
            }),
          "",
          true,
        );
        sampleBtn.setAttribute(
          "data-focus-key",
          `vigia-${w.id}-edit-radar-sample`,
        );
        sampleBtn.disabled = editSample.busy;
        if (editSample.busy) {
          sampleBtn.setAttribute("aria-busy", "true");
          sampleBtn.setAttribute("aria-disabled", "true");
        }
        editRow.append(interestSelect, urlInput, trechoField.el, sampleBtn);
      } else {
        const placeholder =
          w.kind === "ci" || w.kind === "prStatus"
            ? t("Repository (owner/name)")
            : t("Sender address (part of it)");
        const input = h("input", {
          type: "text",
          class: "hub-input vg-edit-input",
          "data-focus-key": `vigia-${w.id}-edit-target`,
          placeholder,
          "aria-label": contextualLabel(placeholder, context),
          value: editTarget,
        }) as HTMLInputElement;
        input.value = editTarget;
        input.addEventListener("input", () => {
          editTarget = input.value;
        });
        input.addEventListener("keydown", (e: KeyboardEvent) => {
          if (e.key === "Enter") saveEdit(w);
        });
        editRow.append(input);
      }
      const saveBtn = contextualButton(
        t("Save"),
        context,
        () => saveEdit(w),
        "primary",
        true,
      );
      saveBtn.setAttribute("data-focus-key", `vigia-${w.id}-edit-save`);
      saveBtn.disabled = savingEdit;
      if (savingEdit) {
        saveBtn.setAttribute("aria-busy", "true");
      }
      const testEditBtn = contextualButton(
        "Testar",
        context,
        () => runEditTest(w),
        "",
        true,
      );
      testEditBtn.setAttribute("data-focus-key", `vigia-${w.id}-edit-test`);
      if (editTest.busy) {
        testEditBtn.setAttribute("aria-busy", "true");
        testEditBtn.setAttribute("aria-disabled", "true");
      }
      const cancelBtn = contextualButton(
        t("Cancel"),
        context,
        cancelEdit,
        "",
        true,
      );
      cancelBtn.setAttribute("data-focus-key", `vigia-${w.id}-edit-cancel`);
      editRow.append(saveBtn, testEditBtn, cancelBtn);
      if (editScope.active) {
        editScope.rebind(editRow);
      }
      card.append(editRow);
      const editPreviewEl = renderTestPreview(
        editTest,
        `vigia-test-edit:${w.id}`,
      );
      if (editPreviewEl) card.append(editPreviewEl);
      if (w.kind === "radar") {
        const editSampleEl = renderRadarSample(
          editSample,
          `vigia-sample-edit:${w.id}`,
        );
        if (editSampleEl) card.append(editSampleEl);
      }
    } else if (displayTarget) {
      card.append(h("div", { class: "av-quote", text: displayTarget }));
      if (w.kind === "radar" && w.radarTrecho) {
        card.append(
          h("div", { class: "hub-note", text: `Trecho: ${w.radarTrecho}` }),
        );
      }
    }
    if (w.ci) {
      const ciClass =
        w.ci.state === "failed" ? "hub-note vg-val-danger" : "hub-note";
      card.append(h("div", { class: ciClass, text: ciLabel(w.ci) }));
      const detail = ciDetail(w.ci);
      if (detail)
        card.append(h("div", { class: "hub-note vg-tabular", text: detail }));
    }
    if (w.radarStatus) {
      card.append(h("div", { class: "hub-note", text: w.radarStatus }));
    }
    if (w.kind === "groupKeyword") {
      const kwCount = w.keywords?.length ?? 0;
      const cd = w.cooldownMin && w.cooldownMin > 0 ? w.cooldownMin : 15;
      const parts = [
        t("{n} keywords", { n: String(kwCount) }),
        t("Cooldown: {min} min", { min: String(cd) }),
      ];
      if (w.urgent) parts.push(t("Urgent"));
      card.append(
        h("div", { class: "hub-note vg-tabular", text: parts.join(" · ") }),
      );
    }
    const actionBtns = h("div", { class: "vg-action-btns" });
    const confirmSlot = h("div", { class: "hub-confirm-slot" });
    const removeBtn = contextualButton(
      t("Remove watcher"),
      context,
      () => {
        deleteConfirm.open({
          message: t(
            "Remove watcher “{name}”? Its run history will also be erased.",
            { name: context },
          ),
          trigger: removeBtn,
          host: confirmSlot,
          onConfirm: () => void VigiaBridge.remove(w.id).then(show),
        });
      },
      "danger",
      true,
    );
    removeBtn.setAttribute("data-focus-key", `vigia-${w.id}-remove`);
    if (w.offByFailures) {
      const reactivateBtn = contextualButton(
        "Reativar vigia",
        context,
        () => void VigiaBridge.setEnabled(w.id, true).then(show),
        "primary",
        true,
      );
      reactivateBtn.setAttribute("data-focus-key", `vigia-${w.id}-reactivate`);
      actionBtns.append(reactivateBtn);
    }
    if (needsTarget(w.kind) && !isEditing) {
      const editBtn = contextualButton(
        t("Edit"),
        context,
        () => startEdit(w),
        "",
        true,
      );
      editBtn.setAttribute("data-focus-key", `vigia-${w.id}-edit`);
      actionBtns.append(editBtn);
    }
    const checkBtn = contextualButton(
      t("Check now"),
      context,
      () => checkNow(w.id),
      "",
      true,
    );
    checkBtn.setAttribute("data-focus-key", `vigia-${w.id}-check`);
    checkBtn.disabled = checkingId === w.id;
    if (checkingId === w.id) {
      checkBtn.setAttribute("aria-busy", "true");
    }
    actionBtns.append(checkBtn, removeBtn);
    card.append(
      h(
        "div",
        { class: "av-actions vg-watcher-actions" },
        h(
          "div",
          { class: "vg-interval-group" },
          h("span", { text: t("Every") }),
          interval,
          h("span", { text: t("min") }),
        ),
        actionBtns,
      ),
      confirmSlot,
    );
    const next = nextLabel(w);
    if (next)
      card.append(h("div", { class: "hub-note vg-tabular", text: next }));
    const failures = failureNote(w);
    const failuresKey = `vigia-watcher-failures:${w.id}`;
    if (failures) {
      card.append(
        alertBanner({
          class: "hub-note ac-error",
          dedupeKey: failuresKey,
          text: failures,
        }),
      );
    } else {
      resetBannerDedupe(failuresKey, "assertive");
    }
    if (w.history.length > 0) {
      card.append(h("div", { class: "hub-note", text: t("Last runs") }));
      for (const entry of w.history) card.append(historyLine(entry));
    }
    return card;
  }

  function drawList(v: VigiaView) {
    redrawPreservingFocus(listBox, () => {
      deleteConfirm.close(false);
      listBox.append(
        h(
          "div",
          { class: "vg-card-head" },
          sectionHeading(t("Watchers"), "vg-card-title"),
        ),
        h("div", {
          class: "hub-note",
          text: t(
            "A check missed while the computer was off is skipped, not made up, and 10 failures in a row turn a watcher off.",
          ),
        }),
      );
      if (v.vigias.length === 0) {
        const emptyCard = emptyState(
          t("No watchers yet."),
          "Crie um vigia para acompanhar conversas, e-mails, CI ou tarefas sem usar nenhum modelo de IA.",
          [
            button(
              t("Add a watcher"),
              () => {
                scrollIntoViewRespectingMotion(addBox, { block: "center" });
                const firstControl = addBox.querySelector?.(
                  "select, input",
                ) as HTMLElement | null;
                firstControl?.focus?.();
              },
              "primary",
              true,
            ),
          ],
        );
        emptyCard.classList.add("hub-state-compact");
        listBox.append(emptyCard);
        return;
      }
      const rows = h("div", { class: "vg-watchers" });
      for (const w of v.vigias) rows.append(watcherCard(w));
      listBox.append(rows);
    });
  }

  function drawAdd(v: VigiaView) {
    redrawPreservingFocus(addBox, () => {
      addBox.append(sectionHeading(t("Add a watcher"), "vg-card-title"));
      const kinds = select(
        KINDS.map((k): [VigiaKind, string] => [k, kindLabel(k)]),
        draft.kind,
        (k) => {
          draft = {
            kind: k,
            target: "",
            radarInterestId: "",
            radarUrl: "",
            radarTrecho: "",
            keywords: "",
            urgent: false,
            cooldownMin: 15,
            interval: defaultInterval(v.defaults, k, draft.interval),
          };
          addTestSeq += 1;
          addTest = { busy: false, preview: null, error: "" };
          addSample = emptySample(addSample.seq + 1);
          resetTestBannerDedupe("vigia-test-add");
          draw();
        },
        t("Watcher type"),
      );
      kinds.setAttribute("data-focus-key", "vigia-add-kind");
      addBox.append(
        kinds,
        h("div", { class: "hub-note", text: kindNote(draft.kind) }),
      );
      if (needsTarget(draft.kind)) {
        if (draft.kind === "message") {
          const chats = select(
            [
              ["", t("Choose the conversation")] as [string, string],
              ...v.chats.map((c): [string, string] => [c.chatId, c.name]),
            ],
            draft.target,
            (id) => {
              draft.target = id;
              message.clearControl(chats, { clearSlotIfEmpty: true });
            },
            t("Conversation"),
          );
          chats.setAttribute("data-focus-key", "vigia-add-target");
          addBox.append(chats);
        } else if (draft.kind === "groupKeyword") {
          const groups = v.chats.filter((c) => c.isGroup);
          const groupSelect = select(
            [
              ["", t("Choose the group")] as [string, string],
              ...groups.map((c): [string, string] => [c.chatId, c.name]),
            ],
            draft.target,
            (id) => {
              draft.target = id;
              message.clearControl(groupSelect, { clearSlotIfEmpty: true });
            },
            t("WhatsApp group"),
          );
          groupSelect.setAttribute("data-focus-key", "vigia-add-target");
          const kwInput = h("input", {
            type: "text",
            class: "hub-input",
            "data-focus-key": "vigia-add-keywords",
            placeholder: t("Keywords separated by commas (up to 10)"),
            "aria-label": t("Keywords separated by commas (up to 10)"),
            value: draft.keywords,
          }) as HTMLInputElement;
          kwInput.value = draft.keywords;
          kwInput.addEventListener("input", () => {
            draft.keywords = kwInput.value;
            message.clearControl(kwInput, { clearSlotIfEmpty: true });
          });
          kwInput.addEventListener("keydown", (e: KeyboardEvent) => {
            if (e.key === "Enter") add();
          });
          const cdInput = h("input", {
            type: "number",
            class: "hub-input",
            min: String(v.minInterval),
            max: String(v.maxInterval),
            "data-focus-key": "vigia-add-cooldown",
            "aria-label": t("Wait between alerts (minutes)"),
            value: String(draft.cooldownMin),
          }) as HTMLInputElement;
          cdInput.value = String(draft.cooldownMin);
          cdInput.addEventListener("input", () => {
            draft.cooldownMin = clampInterval(
              Number(cdInput.value),
              v.minInterval,
              v.maxInterval,
            );
          });
          const urgentRow = h(
            "label",
            { class: "vg-urgent-row" },
            toggle(
              draft.urgent,
              (on) => {
                draft.urgent = on;
              },
              t("Urgent (skip grouping)"),
            ),
            h("span", { class: "hub-note", text: t("Urgent (skip grouping)") }),
          );
          addBox.append(
            groupSelect,
            kwInput,
            h(
              "div",
              { class: "vg-edit-row" },
              h("label", {
                class: "hub-note",
                text: t("Wait between alerts (minutes)"),
              }),
              cdInput,
              urgentRow,
            ),
          );
          if (groups.length === 0) {
            addBox.append(
              h("div", {
                class: "hub-note",
                text: t(
                  "No WhatsApp groups found in the local encrypted copy yet.",
                ),
              }),
            );
          }
        } else if (draft.kind === "radar") {
          const active = activeRadarInterests();
          if (
            interessesLista !== null &&
            draft.radarInterestId &&
            !active.some((item) => item.id === draft.radarInterestId)
          ) {
            draft.radarInterestId = "";
          }
          const interestSelect = select(
            [
              ["", t("Choose a radar interest")] as [string, string],
              ...active.map((item): [string, string] => [item.id, item.tema]),
            ],
            draft.radarInterestId,
            (id) => {
              draft.radarInterestId = id;
              message.clearControl(interestSelect, { clearSlotIfEmpty: true });
            },
            t("Radar interest"),
          );
          interestSelect.setAttribute(
            "data-focus-key",
            "vigia-add-radar-interest",
          );
          const urlInput = h("input", {
            type: "url",
            class: "hub-input",
            "data-focus-key": "vigia-add-radar-url",
            placeholder: "https://exemplo.test/pagina",
            "aria-label": t("Allowed source URL"),
            value: draft.radarUrl,
          }) as HTMLInputElement;
          urlInput.value = draft.radarUrl;
          urlInput.addEventListener("input", () => {
            draft.radarUrl = urlInput.value;
            const next = invalidateSample(
              addSample,
              draft.radarUrl,
              draft.radarTrecho,
            );
            if (next) {
              addSample = next;
              if (view) drawAdd(view);
            }
          });
          urlInput.addEventListener("keydown", (e: KeyboardEvent) => {
            if (e.key === "Enter") add();
          });
          const trechoField = textInput("Trecho da página", {
            placeholder: "Opcional: palavra ou linha para comparar",
            value: draft.radarTrecho,
            onInput: (val) => {
              draft.radarTrecho = val;
              const next = invalidateSample(
                addSample,
                draft.radarUrl,
                draft.radarTrecho,
              );
              if (next) {
                addSample = next;
                if (view) drawAdd(view);
              }
            },
          });
          trechoField.input.setAttribute(
            "data-focus-key",
            "vigia-add-radar-trecho",
          );
          trechoField.input.addEventListener("keydown", (e: KeyboardEvent) => {
            if (e.key === "Enter") add();
          });
          const sampleBtn = button(
            "Ver amostra",
            () =>
              runRadarSample({
                getUrl: () => draft.radarUrl,
                getTrecho: () => draft.radarTrecho,
                getState: () => addSample,
                setState: (next) => {
                  addSample = next;
                },
                redraw: () => {
                  if (view) drawAdd(view);
                },
                urlFocusKey: "vigia-add-radar-url",
                rootEl: addBox,
                dedupeScope: "vigia-sample-add",
              }),
            "",
            true,
          );
          sampleBtn.setAttribute("data-focus-key", "vigia-add-radar-sample");
          sampleBtn.disabled = addSample.busy;
          if (addSample.busy) {
            sampleBtn.setAttribute("aria-busy", "true");
            sampleBtn.setAttribute("aria-disabled", "true");
          }
          addBox.append(
            h(
              "div",
              { class: "vg-edit-row vg-radar-target-row" },
              interestSelect,
              urlInput,
            ),
            h(
              "div",
              { class: "vg-edit-row vg-radar-trecho-row" },
              trechoField.el,
              sampleBtn,
            ),
          );
          const addSampleEl = renderRadarSample(addSample, "vigia-sample-add");
          if (addSampleEl) addBox.append(addSampleEl);
          if (active.length === 0) {
            addBox.append(
              h("div", {
                class: "hub-note vg-radar-empty-note",
                text: t(
                  "Add an active topic in Radar interests first to link a source here.",
                ),
              }),
            );
          }
        } else {
          const placeholder =
            draft.kind === "ci" || draft.kind === "prStatus"
              ? t("Repository (owner/name)")
              : t("Sender address (part of it)");
          const input = h("input", {
            type: "text",
            class: "hub-input",
            "data-focus-key": "vigia-add-target",
            placeholder,
            "aria-label": placeholder,
            value: draft.target,
          }) as HTMLInputElement;
          input.addEventListener("input", () => {
            draft.target = input.value;
          });
          addBox.append(input);
        }
      }
      const every = numberInput(
        draft.interval,
        v.minInterval,
        v.maxInterval,
        t("Interval in minutes"),
        (n) => {
          draft.interval = clampInterval(n, v.minInterval, v.maxInterval);
        },
      );
      every.setAttribute("data-focus-key", "vigia-add-interval");
      const testAddBtn = button("Testar", runDraftTest, "", true);
      testAddBtn.setAttribute("data-focus-key", "vigia-add-test");
      if (addTest.busy) {
        testAddBtn.setAttribute("aria-busy", "true");
        testAddBtn.setAttribute("aria-disabled", "true");
      }
      const addBtn = button(t("Add watcher"), add, "", true);
      addBtn.setAttribute("data-focus-key", "vigia-add-submit");
      addBtn.disabled = addingWatcher;
      if (addingWatcher) {
        addBtn.setAttribute("aria-busy", "true");
      }
      addBox.append(
        h(
          "div",
          { class: "av-actions" },
          h("span", { text: t("Every") }),
          every,
          h("span", { text: t("min") }),
          testAddBtn,
          addBtn,
        ),
      );
      const addPreviewEl = renderTestPreview(addTest, "vigia-test-add");
      if (addPreviewEl) addBox.append(addPreviewEl);
    });
  }

  function briefFeedbackBar(
    alertType: BriefAlertType,
    focusPrefix: string,
    context: string,
    targetHash?: string | null,
  ): HTMLElement {
    const options: {
      label: string;
      outcome: "clicou" | "adiou" | "dispensou" | "calou";
      feedback: string;
    }[] = [
      {
        label: "Útil",
        outcome: "clicou",
        feedback: "Marcado como útil.",
      },
      {
        label: "Depois",
        outcome: "adiou",
        feedback: "Adiado por 1 hora.",
      },
      {
        label: "Dispensar",
        outcome: "dispensou",
        feedback: "Briefing dispensado.",
      },
      {
        label: "Menos disso",
        outcome: "calou",
        feedback: "Vamos mostrar menos avisos desse tipo.",
      },
    ];
    const bar = h("div", {
      class: "av-actions vg-brief-actions",
      "data-alert-type": alertType,
    });
    const presetsSlot = h("div", {
      class: "av-actions vg-brief-snooze-presets",
    });
    presetsSlot.hidden = true;
    const presetScope = createInlineEditorScope();
    const wrap = h("div", { class: "vg-brief-feedback" }, bar, presetsSlot);
    let busy = false;
    let depoisBtn: HTMLButtonElement | null = null;
    const controls: {
      outcome: "clicou" | "adiou" | "dispensou" | "calou";
      btn: HTMLButtonElement;
    }[] = [];

    function setControlsDisabled(disabled: boolean) {
      for (const item of controls) {
        item.btn.disabled = disabled;
        if (disabled) {
          item.btn.setAttribute("aria-disabled", "true");
        } else {
          item.btn.removeAttribute("aria-disabled");
        }
      }
    }

    function closePresets(restoreFocus: boolean) {
      redrawPreservingFocus(
        presetsSlot,
        () => {
          /* esvazia os presets preservando foco antes de devolver ao botão Depois */
        },
        { fallback: () => depoisBtn },
      );
      presetsSlot.hidden = true;
      if (depoisBtn) {
        setExpanded(depoisBtn, false, { controls: null });
      }
      presetScope.close(restoreFocus);
    }

    function openPresets() {
      if (busy || left || presetsSlot.childNodes.length > 0) return;
      const presetBtns: HTMLButtonElement[] = [];
      presetsSlot.hidden = false;
      redrawPreservingFocus(presetsSlot, () => {
        for (const preset of SNOOZE_PRESETS) {
          const pBtn = button(
            preset.label,
            () => {
              if (busy || left) return;
              const nowMs = Date.now();
              const durationMs = snoozePresetDurationMs(
                preset.id,
                new Date(nowMs),
              );
              busy = true;
              message.clear();
              status.clear();
              setControlsDisabled(true);
              for (const pb of presetBtns) {
                pb.disabled = true;
                pb.setAttribute("aria-disabled", "true");
              }
              pBtn.setAttribute("aria-busy", "true");
              const prevSnooze = snoozedBriefs.get(alertType);
              snoozedBriefs.set(alertType, nowMs + durationMs);
              closePresets(false);
              status.show(preset.feedback, { force: true });
              if (view) drawFeed(view);
              void (async () => {
                try {
                  await Bridge.proativoRegistrar(
                    alertType,
                    "adiou",
                    targetHash ?? null,
                    durationMs,
                  );
                  if (left) return;
                  bar.setAttribute("data-feedback-outcome", "adiou");
                  for (const item of controls) {
                    item.btn.setAttribute(
                      "aria-pressed",
                      item.outcome === "adiou" ? "true" : "false",
                    );
                  }
                } catch (err) {
                  if (left) return;
                  if (prevSnooze === undefined) snoozedBriefs.delete(alertType);
                  else snoozedBriefs.set(alertType, prevSnooze);
                  status.clear();
                  message.show(
                    formatUserError(
                      err,
                      "Não foi possível registrar seu retorno agora.",
                      { context: "hub.vigia.briefFeedback" },
                    ).text,
                    { force: true },
                  );
                  if (view) drawFeed(view);
                } finally {
                  busy = false;
                  if (!left) {
                    pBtn.removeAttribute("aria-busy");
                    if (!isBriefSnoozed(alertType)) {
                      setControlsDisabled(false);
                    }
                  }
                }
              })();
            },
            "",
            true,
          );
          pBtn.setAttribute(
            "data-focus-key",
            `${focusPrefix}-adiou-${preset.id}`,
          );
          presetBtns.push(pBtn);
          presetsSlot.append(pBtn);
        }
      });
      if (depoisBtn) {
        setExpanded(depoisBtn, true, {
          controls: presetsSlot,
          controlsIdPrefix: "vg-snooze-presets",
        });
      }
      presetScope.open({
        container: presetsSlot,
        initialFocus: presetBtns[0] ?? null,
        trigger: () => depoisBtn,
        onEscape: () => closePresets(true),
      });
    }

    for (const opt of options) {
      const btn = contextualButton(
        opt.label,
        context,
        () => {
          if (busy || left) return;
          if (opt.outcome === "adiou") {
            if (presetsSlot.hidden) openPresets();
            else closePresets(true);
            return;
          }
          busy = true;
          message.clear();
          status.clear();
          if (!presetsSlot.hidden) closePresets(false);
          setControlsDisabled(true);
          btn.setAttribute("aria-busy", "true");
          void (async () => {
            try {
              await Bridge.proativoRegistrar(
                alertType,
                opt.outcome,
                targetHash ?? null,
              );
              if (left) return;
              bar.setAttribute("data-feedback-outcome", opt.outcome);
              for (const item of controls) {
                item.btn.setAttribute(
                  "aria-pressed",
                  item.outcome === opt.outcome ? "true" : "false",
                );
              }
              status.show(opt.feedback, { force: true });
            } catch (err) {
              if (left) return;
              status.clear();
              message.show(
                formatUserError(
                  err,
                  "Não foi possível registrar seu retorno agora.",
                  { context: "hub.vigia.briefFeedback" },
                ).text,
                { force: true },
              );
            } finally {
              busy = false;
              if (!left) {
                btn.removeAttribute("aria-busy");
                setControlsDisabled(false);
              }
            }
          })();
        },
        "",
        true,
      );
      btn.setAttribute("aria-pressed", "false");
      btn.setAttribute("data-focus-key", `${focusPrefix}-${opt.outcome}`);
      if (opt.outcome === "adiou") {
        depoisBtn = btn;
        setExpanded(btn, false, { controls: null });
      }
      controls.push({ outcome: opt.outcome, btn });
      bar.append(btn);
    }
    return wrap;
  }

  function renderBeforeBrief(b: BeforeBrief): HTMLElement {
    const title = t("In {min} min: {title}", {
      min: String(b.minutes),
      title: b.title,
    });
    const card = h("article", { class: "vg-card vg-card-before" });
    card.append(
      h(
        "header",
        { class: "vg-card-head" },
        h("h3", {
          class: "vg-brief-title",
          text: title,
        }),
        h("span", {
          class: "vg-brief-time vg-tabular",
          text: shortClock(b.atMs),
        }),
      ),
    );

    let hasContext = false;

    if (b.tasks.length > 0) {
      hasContext = true;
      const ul = h("ul", { class: "vg-brief-list" });
      for (const task of b.tasks) {
        ul.append(h("li", { text: task }));
      }
      card.append(
        h(
          "div",
          { class: "vg-brief-section" },
          h("h4", { class: "vg-brief-subhead", text: t("Linked tasks") }),
          ul,
        ),
      );
    }

    if (b.mails.length > 0) {
      hasContext = true;
      const ul = h("ul", { class: "vg-brief-list" });
      for (const mail of b.mails) {
        ul.append(
          h("li", {
            text: mail.sender
              ? `${mail.sender} · ${mail.subject}`
              : mail.subject,
          }),
        );
      }
      card.append(
        h(
          "div",
          { class: "vg-brief-section" },
          h("h4", { class: "vg-brief-subhead", text: t("Related e-mails") }),
          ul,
        ),
      );
    }

    if (b.chats.length > 0) {
      hasContext = true;
      const chatWrap = h(
        "div",
        { class: "vg-brief-section" },
        h("h4", { class: "vg-brief-subhead", text: t("Recent messages") }),
      );
      for (const chat of b.chats) {
        const label = chat.waiting
          ? `${chat.name} · ${t("Waiting for your reply")}`
          : chat.name;
        chatWrap.append(h("div", { class: "vg-chat-name", text: label }));
        if (chat.messages.length > 0) {
          const ul = h("ul", { class: "vg-brief-list" });
          for (const msg of chat.messages) {
            const who = msg.fromMe ? t("You") : chat.name;
            ul.append(h("li", { text: `${who}: ${msg.text}` }));
          }
          chatWrap.append(ul);
        }
      }
      card.append(chatWrap);
    }

    const memoriaNotas = b.memoriaNotas ?? [];
    if (memoriaNotas.length > 0) {
      hasContext = true;
      const ul = h("ul", { class: "vg-brief-list" });
      for (const nota of memoriaNotas) {
        ul.append(h("li", { text: nota }));
      }
      card.append(
        h(
          "div",
          { class: "vg-brief-section" },
          h("h4", { class: "vg-brief-subhead", text: t("Related memory") }),
          ul,
        ),
      );
    }

    if (b.promises > 0) {
      hasContext = true;
      card.append(
        h(
          "div",
          { class: "vg-brief-footer" },
          h("span", { class: "vg-brief-label", text: t("Open promises") }),
          h("span", {
            class: "vg-brief-val vg-tabular",
            text: String(b.promises),
          }),
        ),
      );
    }

    if (!hasContext) {
      card.append(
        h("div", {
          class: "hub-note",
          text: t("No linked conversation, task, or e-mail found."),
        }),
      );
    }

    card.append(briefFeedbackBar("antes", `vg-brief-antes-${b.atMs}`, title));
    return card;
  }

  function renderSummaryBrief(s: SummaryBrief): HTMLElement {
    const title = t("Daily summary · {time}", { time: clock(s.atMs) });
    const c = s.counts;
    const rows: [string, string, boolean?][] = [
      [t("Conversations waiting"), countValue(c.waiting)],
      [t("Tasks due today"), countValue(c.tasksToday)],
      [t("Appointments today"), countValue(c.eventsToday)],
      [t("Unread e-mails"), countValue(c.mailUnread)],
      [t("Orbit open items"), countValue(c.orbitOpen)],
      [t("Quota"), quotaSummaryValue(c.claudePct, c.codexPct)],
      [t("CI"), ciSummaryValue(c), c.ciFailed > 0],
      [t("Local builds"), buildsSummaryValue(c)],
    ];
    const grid = h("div", { class: "vg-counts-grid vg-tabular" });
    for (const [label, value, danger] of rows) {
      grid.append(
        h(
          "div",
          { class: "vg-count-row" },
          h("span", { class: "vg-count-label", text: label }),
          h("span", {
            class: danger ? "vg-count-val vg-val-danger" : "vg-count-val",
            text: value,
          }),
        ),
      );
    }
    return h(
      "article",
      { class: "vg-card vg-card-summary" },
      h("h3", {
        class: "vg-card-title vg-tabular",
        text: title,
      }),
      grid,
      briefFeedbackBar("resumo", `vg-brief-resumo-${s.atMs}`, title),
    );
  }

  function renderAlertsBrief(alerts: AlertBrief[]): HTMLElement {
    const title = t("Recent watcher alerts");
    const list = h("ul", { class: "vg-alert-list vg-tabular" });
    for (const alert of alerts) {
      const li = h(
        "li",
        { class: "vg-alert-item" },
        h("span", {
          class: "vg-alert-time",
          text: shortClock(alert.atMs),
        }),
        h("span", { class: "vg-alert-sep", text: " · " }),
        h("span", {
          class: "vg-alert-body",
          text: alertBriefText(alert),
        }),
      );
      if (alert.kind === "prEvent") {
        const safeUrl = safeExternalPrUrl(alert.sourceUrl);
        if (safeUrl) {
          const open = button(
            t("Open PR"),
            () => void Bridge.openUrl(safeUrl),
            "subtle",
            true,
          );
          open.setAttribute(
            "data-focus-key",
            `vigia-pr-${alert.repo}-${alert.prNumber ?? 0}-${alert.estado}`,
          );
          li.append(h("span", { class: "vg-alert-sep", text: " · " }), open);
        }
      }
      list.append(li);
    }
    return h(
      "article",
      { class: "vg-card vg-card-alerts" },
      h("h3", {
        class: "vg-card-title",
        text: title,
      }),
      list,
      briefFeedbackBar("vigia", "vg-brief-vigia", title),
    );
  }

  function renderAfterBrief(a: AfterBrief): HTMLElement {
    const title = `Pós-reunião: ${a.title}`;
    const card = h(
      "article",
      { class: "vg-card vg-card-after" },
      h(
        "header",
        { class: "vg-card-head" },
        h("h3", {
          class: "vg-brief-title",
          text: title,
        }),
        h("span", {
          class: "vg-brief-time vg-tabular",
          text: shortClock(a.atMs),
        }),
      ),
    );

    if (a.summary) {
      card.append(
        h("p", {
          class: "hub-note",
          text: a.summary,
        }),
      );
    }

    const footerRows: HTMLElement[] = [
      h(
        "div",
        { class: "vg-brief-footer-row" },
        h("span", { class: "vg-brief-label", text: "Ações extraídas" }),
        h("span", {
          class: "vg-brief-val vg-tabular",
          text: String(a.todosCount),
        }),
      ),
    ];

    if (a.preparedCount > 0) {
      footerRows.push(
        h(
          "div",
          { class: "vg-brief-footer-row" },
          h("span", {
            class: "vg-brief-label",
            text: "Preparados em Esperando você",
          }),
          h("span", {
            class: "vg-brief-val vg-tabular",
            text: String(a.preparedCount),
          }),
        ),
      );
    }

    card.append(
      h(
        "div",
        {
          class:
            footerRows.length > 1
              ? "vg-brief-footer vg-brief-footer-stack"
              : "vg-brief-footer",
        },
        ...footerRows,
      ),
      briefFeedbackBar("depois", `vg-brief-depois-${a.atMs}`, title),
    );

    return card;
  }

  function drawFeed(v: VigiaView) {
    redrawPreservingFocus(feedCol, () => {
      feedCol.append(
        h("h2", {
          class: "vg-eyebrow",
          text: t("Latest briefs"),
        }),
      );

      const nowMs = Date.now();
      const befores = isBriefSnoozed("antes", nowMs)
        ? []
        : (v.recentBefores ?? []);
      const afters = isBriefSnoozed("depois", nowMs)
        ? []
        : (v.recentAfters ?? []);
      const alerts = isBriefSnoozed("vigia", nowMs)
        ? []
        : (v.recentAlerts ?? []);
      const summary = isBriefSnoozed("resumo", nowMs)
        ? null
        : (v.latestSummary ?? null);

      if (
        befores.length === 0 &&
        afters.length === 0 &&
        !summary &&
        alerts.length === 0
      ) {
        feedCol.append(
          h(
            "article",
            { class: "vg-card vg-empty" },
            h("h3", {
              class: "vg-card-title",
              text: t("No briefs yet"),
            }),
            h("p", {
              class: "hub-note",
              text: t(
                "Summaries, 30-minute appointment briefs, and watcher alerts appear here as they run, even when WhatsApp self-chat is off.",
              ),
            }),
          ),
        );
        return;
      }

      for (const b of befores) {
        feedCol.append(renderBeforeBrief(b));
      }
      for (const a of afters) {
        feedCol.append(renderAfterBrief(a));
      }
      if (summary) {
        feedCol.append(renderSummaryBrief(summary));
      }
      if (alerts.length > 0) {
        feedCol.append(renderAlertsBrief(alerts));
      }
    });
  }

  function add() {
    if (!view || addingWatcher || left) return;
    if (view.vigias.length >= view.maxVigias) {
      message.show(t("The limit of watchers was reached."), { force: true });
      return;
    }
    let target = draft.target.trim();
    if (draft.kind === "radar") {
      const resolved = resolveRadarTarget(
        draft.radarInterestId,
        draft.radarUrl,
        activeRadarInterests().length === 0,
      );
      if (resolved.error !== null) {
        const focusKey = !draft.radarInterestId.trim()
          ? "vigia-add-radar-interest"
          : "vigia-add-radar-url";
        const targetControl = addBox.querySelector(
          `[data-focus-key="${focusKey}"]`,
        ) as HTMLElement | null;
        message.show(resolved.error, {
          force: true,
          controls: targetControl ? [targetControl] : undefined,
          clearOnInput: true,
          focusFirst: true,
        });
        return;
      }
      target = resolved.target;
    } else {
      const problem = needsTarget(draft.kind)
        ? targetError(draft.kind, draft.target)
        : null;
      if (problem) {
        const targetControl = addBox.querySelector(
          '[data-focus-key="vigia-add-target"]',
        ) as HTMLElement | null;
        message.show(problem, {
          force: true,
          controls: targetControl ? [targetControl] : undefined,
          clearOnInput: true,
          focusFirst: true,
        });
        return;
      }
    }
    let addOptions:
      | {
          keywords?: string[];
          urgent?: boolean;
          cooldownMin?: number;
          radarTrecho?: string;
        }
      | undefined;
    if (draft.kind === "groupKeyword") {
      const parsed = parseKeywords(draft.keywords);
      if (parsed.error !== null) {
        const kwControl = addBox.querySelector(
          '[data-focus-key="vigia-add-keywords"]',
        ) as HTMLElement | null;
        message.show(parsed.error, {
          force: true,
          controls: kwControl ? [kwControl] : undefined,
          clearOnInput: true,
          focusFirst: true,
        });
        return;
      }
      addOptions = {
        keywords: parsed.keywords,
        urgent: draft.urgent,
        cooldownMin: clampInterval(
          draft.cooldownMin,
          view.minInterval,
          view.maxInterval,
        ),
      };
    } else if (draft.kind === "radar" && draft.radarTrecho.trim() !== "") {
      addOptions = { radarTrecho: draft.radarTrecho.trim() };
    }
    addingWatcher = true;
    message.clear();
    drawAdd(view);
    void VigiaBridge.add(
      draft.kind,
      target,
      clampInterval(draft.interval, view.minInterval, view.maxInterval),
      addOptions,
    ).then((r) => {
      addingWatcher = false;
      if (left) return;
      const saved = r.ok && isValidView(r.value);
      if (saved) {
        draft = {
          kind: draft.kind,
          target: "",
          radarInterestId: "",
          radarUrl: "",
          radarTrecho: "",
          keywords: "",
          urgent: false,
          cooldownMin: 15,
          interval: defaultInterval(
            r.value.defaults ?? view?.defaults,
            draft.kind,
            draft.interval,
          ),
        };
        addTestSeq += 1;
        addTest = { busy: false, preview: null, error: "" };
        addSample = emptySample(addSample.seq + 1);
        resetTestBannerDedupe("vigia-test-add");
      }
      show(r);
      if (!saved && view) drawAdd(view);
    });
  }

  function draw() {
    if (!view) return;
    drawSummary(view);
    drawBefore(view);
    drawAfter(view);
    drawList(view);
    drawAdd(view);
    drawFeed(view);
  }

  // A pausa automática é global (Rust): a página só mostra o aviso e chama o religar, como em Avisos.
  let autoPaused = false;
  function drawPausa() {
    redrawPreservingFocus(pausedBox, () => {
      pausedBox.hidden = !autoPaused;
      if (autoPaused) {
        pausedBox.append(
          autoPausedCard(() => {
            void AvisosBridge.resume().then((r) => {
              if (left) return;
              if (!r.ok) {
                message.show(r.error, { force: true });
                return;
              }
              autoPaused = r.value?.autoPaused === true;
              drawPausa();
            });
          }),
        );
      }
    });
  }
  const reloadPausa = () => {
    if (left) return Promise.resolve();
    return AvisosBridge.view().then((r) => {
      if (left || !r.ok) return;
      autoPaused = r.value?.autoPaused === true;
      drawPausa();
    });
  };

  const reload = () => {
    if (left || loading || savingMcPause) return Promise.resolve();
    loading = true;
    const seq = viewSeq;
    return VigiaBridge.view()
      .then((r) => {
        // Pausou enquanto lia: a resposta da pausa traz a tela atual.
        if (left || seq !== viewSeq) return;
        // Uma leitura nova não apaga o que o dono estava escrevendo no formulário.
        if (r.ok && isValidView(r.value) && !view)
          draft = {
            ...draft,
            interval: defaultInterval(
              r.value.defaults,
              draft.kind,
              draft.interval,
            ),
          };
        show(r);
      })
      .finally(() => {
        loading = false;
      });
  };
  const unlisten = await onEvent("vigia-changed", () => void reload());
  const unlistenPausa = await onEvent(
    "proativo-changed",
    () => void reloadPausa(),
  );
  ctx.onLeave = () => {
    left = true;
    deleteConfirm.close(false);
    editScope.close(false);
    interesses.cleanup();
    unlisten();
    unlistenPausa();
  };
  void interesses.reload();
  await Promise.all([reload(), reloadPausa()]);
}
