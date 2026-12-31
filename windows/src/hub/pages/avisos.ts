// Página "Avisos" do Hub (J6): o que o Lumen avisou por conta própria (conversa esperando, promessa
// do dia, sugestões), as promessas tiradas das suas conversas com a data, o limite de cada conversa
// e o horário de silêncio. O Lumen só propõe: aqui o dono dispensa, marca como feita ou preenche
// uma data; nada é enviado nem gravado fora do Lumen. Não há timer: a página lê quando abre e
// quando o Rust avisa que mudou. Todo texto de conversa entra na tela como texto (textContent).

import {
  type AcaoPermissao,
  type Aviso,
  AvisosBridge,
  type AvisosResult,
  type AvisosView,
  avisoNote,
  avisoTitle,
  type CanalPermissao,
  CONCENTRACAO_ATE_DESLIGAR_MS,
  clampFollowupDays,
  clampHours,
  concentracaoAtiva,
  DEFAULT_FOLLOWUP_DAYS,
  daysLabel,
  type EstadoSilencio,
  hhmmDeMinutos,
  horaMinuto,
  hoursLabel,
  MAX_FOLLOWUP_DAYS,
  MAX_HOURS,
  minutosDoDia,
  MIN_FOLLOWUP_DAYS,
  MIN_HOURS,
  openPromises,
  type PedidoSilencio,
  type PermissaoCanal,
  PermissoesBridge,
  permissoesValidas,
  type PreviaDecisoes,
  PrevisaBridge,
  type PromiseCard,
  promiseTaskDraft,
  promiseWhen,
  rotuloCanalPermissao,
  rotuloExemplo,
  SilencioBridge,
  textoAcao,
} from "../../core/avisos";
import { Bridge, emitToWindow, onEvent, TasksBridge } from "../../core/bridge";
import {
  buildPreparedActionChatContext,
  canDismissAction,
  dispatchPreparedActionRoute,
  EsperandoVoceBridge,
  isActionPending,
  type PreparedActionView,
  type SourceFilter,
} from "../../core/esperando-voce";
import { State } from "../../core/state";
import { statusBanner } from "../../core/live-region";
import { createMemoryQueueHandlers } from "../../core/memoria";
import { userErrorText } from "../../core/user-error";
import { scrollIntoViewRespectingMotion } from "../../core/motion";
import { t } from "../../i18n/runtime";
import { getFocusable, redrawPreservingFocus } from "../../views/a11y";
import { clear, h, setExpanded } from "../../views/dom";
import { buildEsperandoVoceQueue } from "../../views/esperando-voce";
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
  emptyState,
  fieldRow,
  sectionHeading,
  sectionNoticeSlot,
  toggle,
} from "../ui";

export async function avisosPage(page: HTMLElement, ctx: HubContext) {
  page.append(
    ctx.hero(
      "avisos",
      t("Notices"),
      t(
        "What Lumen noticed on its own: conversations waiting, promises and suggestions. It only proposes; nothing is sent or saved without your click.",
      ),
      [],
      true,
    ),
  );
  const message = sectionNoticeSlot();
  const brain = h("div", { class: "hub-note" });
  const pausedBox = h("div", { class: "av-list" });
  const esperandoBox = anchor(
    "avisos.esperando",
    h("div", { class: "av-list" }),
  );
  const noticesBox = h("div", { class: "av-list" });
  let noticesHeadingEl: HTMLElement | null = null;
  const heldBox = h("div", { class: "av-list" });
  const promisesBox = h("div", { class: "av-list" });
  const permissoesMsg = sectionNoticeSlot();
  const permissoesList = h("div", { class: "av-list" });
  const permissoesBox = anchor(
    "avisos.permissoes",
    h(
      "div",
      {
        class: "av-card",
        "data-kind": "permissoes-canais",
        role: "group",
        "aria-labelledby": "av-permissoes-titulo",
        "aria-describedby": "av-permissoes-dica",
      },
      (() => {
        const heading = sectionHeading(
          t("Channel approval permissions"),
          "av-title",
        );
        heading.setAttribute("id", "av-permissoes-titulo");
        return heading;
      })(),
      h("div", {
        class: "hub-note",
        id: "av-permissoes-dica",
        text: t(
          "Choose which channels can approve or reject mission prompts. Only the island and the Hub can approve.",
        ),
      }),
      permissoesMsg.el,
      permissoesList,
    ),
  );
  const settingsBox = h("div", { class: "av-settings" });
  let pendingPromiseFocusId: string | null =
    ctx.consumeNavigationTarget?.()?.promiseId ?? null;

  // Silêncio (AP05): concentração, modo privado e pausa global. Quem decide é o Rust; a tela só
  // pede o modo e mostra o estado que o Rust devolve. Um pedido recusado deixa a tela como estava.
  let silence: EstadoSilencio | null = null;
  const silenceMsg = sectionNoticeSlot();
  const silenceConfirm = createInlineConfirmScope();
  const focusHeading = cardHeading(t("Focus time"), "av-title");
  focusHeading.setAttribute("id", "av-silencio-foco");
  focusHeading.tabIndex = -1;
  const focusStatus = h("div", { class: "hub-note" });
  const focusBody = h("div", {
    class: "av-actions",
    role: "group",
    "aria-labelledby": "av-silencio-foco",
    "aria-describedby": "av-silencio-foco-dica",
  });
  const privateHeading = cardHeading(t("Private mode"), "av-title");
  privateHeading.setAttribute("id", "av-silencio-privado");
  privateHeading.tabIndex = -1;
  const privateStatus = h("div", { class: "hub-note" });
  const privateBody = h("div", {
    class: "av-actions",
    role: "group",
    "aria-labelledby": "av-silencio-privado",
    "aria-describedby": "av-silencio-privado-dica",
  });
  const pauseHeading = cardHeading(t("Global pause"), "av-title");
  pauseHeading.setAttribute("id", "av-silencio-pausa");
  pauseHeading.tabIndex = -1;
  const pauseStatus = h("div", { class: "hub-note" });
  const pauseConfirmSlot = h("div", { class: "hub-confirm-slot" });
  const pauseBody = h("div", {
    class: "av-actions",
    role: "group",
    "aria-labelledby": "av-silencio-pausa",
    "aria-describedby": "av-silencio-pausa-dica",
  });
  // Horário de silêncio (AP05.2): das HH:MM às HH:MM, que pode cruzar a meia-noite. Os inputs são
  // de hora nativos; o Rust valida (0 a 1439, início diferente do fim) e devolve o estado.
  const scheduleHeading = cardHeading(t("Quiet schedule"), "av-title");
  scheduleHeading.setAttribute("id", "av-silencio-horario");
  scheduleHeading.tabIndex = -1;
  const scheduleStatus = h("div", { class: "hub-note" });
  const scheduleStart = h("input", {
    type: "time",
    class: "hub-input",
  }) as HTMLInputElement;
  const scheduleEnd = h("input", {
    type: "time",
    class: "hub-input",
  }) as HTMLInputElement;
  // Valor pela propriedade, não pelo atributo: é o que o campo lê de fato.
  scheduleStart.value = "22:00";
  scheduleEnd.value = "07:00";
  const scheduleFields = h(
    "div",
    {
      class: "av-actions",
      role: "group",
      "aria-labelledby": "av-silencio-horario",
    },
    h("label", {}, t("Start of quiet schedule"), " ", scheduleStart),
    h("label", {}, t("End of quiet schedule"), " ", scheduleEnd),
  );
  const scheduleBody = h("div", { class: "av-actions" });
  const heldNote = h("div", { class: "hub-note" });
  // Prévia (AP05.1): o que os avisos fariam agora, com exemplos fixos e inventados. O Rust calcula;
  // a tela só pede de novo ao abrir e quando o silêncio muda. Resposta antiga não sobrepõe a nova.
  let previaSeq = 0;
  const previaMsg = sectionNoticeSlot();
  const previaList = h("ul", {
    class: "av-list",
    "aria-labelledby": "av-previa-titulo",
  });
  const previaBox = anchor(
    "avisos.previa",
    h(
      "div",
      {
        class: "av-card",
        "data-kind": "previa",
        role: "group",
        "aria-labelledby": "av-previa-titulo",
        "aria-describedby": "av-previa-dica",
      },
      (() => {
        const heading = sectionHeading(
          t("How notices would arrive now"),
          "av-title",
        );
        heading.setAttribute("id", "av-previa-titulo");
        return heading;
      })(),
      h("div", {
        class: "hub-note",
        id: "av-previa-dica",
        text: t(
          "Preview with invented examples. Nothing is sent, saved or changed.",
        ),
      }),
      previaMsg.el,
      previaList,
    ),
  );
  const scheduleSection = anchor(
    "avisos.quiet",
    h(
      "div",
      { class: "av-schedule-block" },
      scheduleHeading,
      h("div", {
        class: "hub-note",
        text: t(
          "Within these times every notice is held, critical ones included. When the time ends, only what is still valid comes out. It can cross midnight, like 22:00 to 07:00.",
        ),
      }),
      scheduleStatus,
      scheduleFields,
      scheduleBody,
    ),
  );
  const silenceBox = anchor(
    "avisos.silencio",
    h(
      "div",
      {
        class: "av-card",
        "data-kind": "silencio",
        role: "group",
        "aria-labelledby": "av-silencio-titulo",
      },
      (() => {
        const heading = sectionHeading(t("Silence"), "av-title");
        heading.setAttribute("id", "av-silencio-titulo");
        return heading;
      })(),
      silenceMsg.el,
      focusHeading,
      h("div", {
        class: "hub-note",
        id: "av-silencio-foco-dica",
        text: t(
          "Holds every notice, critical ones included, until the time ends. Approval requests keep waiting for you.",
        ),
      }),
      focusStatus,
      focusBody,
      privateHeading,
      h("div", {
        class: "hub-note",
        id: "av-silencio-privado-dica",
        text: t(
          "Private mode pauses window observation and memory learning. Notices held while it is on are dropped when you turn it off. Notices keep arriving, and approval requests stay visible on the island.",
        ),
      }),
      privateStatus,
      privateBody,
      pauseHeading,
      h("div", {
        class: "hub-note",
        id: "av-silencio-pausa-dica",
        text: t("While on, notices are discarded and do not come back later."),
      }),
      pauseStatus,
      pauseBody,
      pauseConfirmSlot,
      scheduleSection,
      heldNote,
    ),
  );

  // Faixa compacta de resumo do silêncio + painel secundário recolhível com Silêncio e Prévia.
  const silenceSummaryText = h("span", {
    class: "av-silence-strip-text",
    text: t("Silence is off."),
  });
  const silenceSummaryActions = h("div", { class: "av-silence-strip-actions" });
  const silenceDrawerSummary = h("summary", {
    class: "av-secondary-summary",
    text: "Detalhes de silêncio e prévia",
  });
  const silenceDrawer = h(
    "details",
    {
      class: "av-secondary-drawer",
      id: "av-silencio-drawer",
    },
    silenceDrawerSummary,
    h("div", { class: "av-secondary-body" }, silenceBox, previaBox),
  ) as HTMLDetailsElement;
  const toggleDrawerBtn = button(
    t("Silence and preview"),
    () => {
      const next = !silenceDrawer.open;
      silenceDrawer.open = next;
      setExpanded(toggleDrawerBtn, next, { controls: silenceDrawer });
      if (next) silenceDrawer.scrollIntoView?.({ block: "nearest" });
    },
    "",
    true,
  );
  setExpanded(toggleDrawerBtn, false, { controls: silenceDrawer });
  silenceDrawer.addEventListener("toggle", () => {
    setExpanded(toggleDrawerBtn, silenceDrawer.open, {
      controls: silenceDrawer,
    });
  });
  const silenceSummaryStrip = h(
    "div",
    {
      class: "av-silence-strip",
      "data-kind": "silence-strip",
      role: "region",
      "aria-label": t("Silence"),
    },
    silenceSummaryText,
    silenceSummaryActions,
  );

  page.append(
    message.el,
    brain,
    pausedBox,
    silenceSummaryStrip,
    esperandoBox,
    noticesBox,
    heldBox,
    promisesBox,
    silenceDrawer,
    permissoesBox,
    settingsBox,
  );

  let view: AvisosView | null = null;
  let permissoes: PermissaoCanal[] = [];
  let permissoesSeq = 0;
  let preparedItems: PreparedActionView[] = [];
  let preparedLoading = true;
  let preparedError: string | null = null;
  const preparedBusy = new Set<string>();
  let preparedFilter: SourceFilter = "all";
  let preparedFeedback: string | null = null;
  let left = false;

  function drawEsperando() {
    if (left) return;
    redrawPreservingFocus(
      esperandoBox,
      () => {
        esperandoBox.append(
          buildEsperandoVoceQueue({
            items: preparedItems,
            nowMs: Date.now(),
            filter: preparedFilter,
            loading: preparedLoading,
            loadError: preparedError,
            onRetry: () => void reloadEsperando(true),
            busyIds: preparedBusy,
            feedback: preparedFeedback,
            onFilter: (next) => {
              preparedFilter = next;
              drawEsperando();
            },
            onExecute: (item, draftOverride) => {
              if (!item.decisionToken || preparedBusy.has(item.id)) return;
              preparedBusy.add(item.id);
              drawEsperando();
              void EsperandoVoceBridge.execute(
                item.id,
                item.decisionToken,
                draftOverride,
              )
                .then((res) => {
                  if (left) return;
                  if (!res.ok) {
                    preparedFeedback = res.error;
                    return;
                  }
                  preparedFeedback =
                    res.value.card.receipt?.message ?? "Ação preparada pronta.";
                  void reloadEsperando();
                  dispatchPreparedActionRoute(res.value.nextRoute, {
                    kanban: () => ctx.navigate("kanban"),
                    vigia: () => ctx.navigate("avisos"),
                    tasks: () => ctx.navigate("tasks"),
                    agenda: () => {
                      const proposalId =
                        res.value.card.receipt?.targetRef ??
                        item.agendaProposal?.proposalId;
                      ctx.navigate(
                        "agenda",
                        proposalId ? { proposalId } : undefined,
                      );
                    },
                    integrations: () => ctx.navigate("integrations"),
                  });
                })
                .finally(() => {
                  preparedBusy.delete(item.id);
                  if (!left) drawEsperando();
                });
            },
            onAskLumen: (item) => {
              const handoff = buildPreparedActionChatContext(item);
              State.setPreparedActionContext(handoff);
              void emitToWindow(
                "island",
                "prepared-action-chat-handoff",
                handoff,
              );
              void Bridge.triggerShortcut("openChat");
            },
            onDismiss: (item) => {
              if (
                !canDismissAction(item, Date.now()) ||
                preparedBusy.has(item.id)
              ) {
                return;
              }
              const token = item.decisionToken ?? "";
              preparedBusy.add(item.id);
              drawEsperando();
              void EsperandoVoceBridge.dismiss(item.id, token)
                .then((res) => {
                  if (left) return;
                  preparedFeedback = res.ok
                    ? (res.value.receipt?.message ?? "Dispensado.")
                    : res.error;
                  void reloadEsperando();
                })
                .finally(() => {
                  preparedBusy.delete(item.id);
                  if (!left) drawEsperando();
                });
            },
            onSnooze: (item, durationMs, feedback) => {
              if (!item.decisionToken || preparedBusy.has(item.id)) return;
              preparedBusy.add(item.id);
              drawEsperando();
              void EsperandoVoceBridge.snooze(
                item.id,
                item.decisionToken,
                durationMs,
              )
                .then((res) => {
                  if (left) return;
                  if (!res.ok) {
                    preparedFeedback = res.error;
                    return;
                  }
                  preparedItems = preparedItems.filter((p) => p.id !== item.id);
                  preparedFeedback = feedback;
                  void reloadEsperando();
                })
                .finally(() => {
                  preparedBusy.delete(item.id);
                  if (!left) drawEsperando();
                });
            },
            onReprepare: (item) => {
              if (preparedBusy.has(item.id)) return;
              preparedBusy.add(item.id);
              drawEsperando();
              void EsperandoVoceBridge.reprepare(item.id)
                .then((res) => {
                  if (left) return;
                  if (!res.ok) {
                    preparedFeedback = res.error;
                    return;
                  }
                  preparedFeedback =
                    "Novo rascunho preparado com validade de 24 horas.";
                  void reloadEsperando();
                })
                .finally(() => {
                  preparedBusy.delete(item.id);
                  if (!left) drawEsperando();
                });
            },
            onConfirmTask: async (item, input) => {
              if (!item.decisionToken || preparedBusy.has(item.id)) return;
              preparedBusy.add(item.id);
              try {
                const res = await EsperandoVoceBridge.confirmTask(
                  item.id,
                  item.decisionToken,
                  input,
                );
                if (left) return;
                if (!res.ok) {
                  preparedFeedback = res.error;
                  throw new Error(res.error);
                }
                preparedFeedback =
                  res.value.card.receipt?.message ??
                  "Tarefa salva após sua confirmação.";
                void reloadEsperando();
              } finally {
                preparedBusy.delete(item.id);
              }
            },
            ...createMemoryQueueHandlers({
              busy: preparedBusy,
              isAlive: () => !left,
              setFeedback: (msg) => {
                preparedFeedback = msg;
              },
              removeItem: (itemId) => {
                preparedItems = preparedItems.filter((p) => p.id !== itemId);
              },
              reload: () => {
                void reloadEsperando();
              },
              draw: drawEsperando,
            }),
            onAskRadarLumen: (prompt) => {
              // Erro (ex.: pausa ligada) aparece no aviso da fila, não some em silêncio.
              Bridge.openChatWithPrompt(prompt).catch((err: unknown) => {
                if (left) return;
                preparedFeedback = userErrorText(
                  err,
                  "Não foi possível abrir o chat com este cartão.",
                );
                drawEsperando();
              });
            },
          }),
        );
      },
      {
        fallback: () =>
          getFocusable(noticesBox)[0] ?? getFocusable(promisesBox)[0] ?? null,
      },
    );
  }

  /** Um campo de texto da fila com o foco: um redesenho apagaria o que o dono está escrevendo. */
  function digitandoNaFila(): boolean {
    const ativo = document.activeElement as HTMLElement | null;
    return (
      !!ativo && esperandoBox.contains(ativo) && ativo.tagName === "TEXTAREA"
    );
  }
  let esperandoAdiado = false;
  // Sem timer (D10): ao sair do campo, ou clicar na fila, aplica a recarga que ficou adiada.
  esperandoBox.addEventListener("focusout", (e) => {
    const proximo = (e as FocusEvent).relatedTarget as Node | null;
    if (esperandoAdiado && !(proximo && esperandoBox.contains(proximo))) {
      esperandoAdiado = false;
      void buscarEsperando();
    }
  });
  esperandoBox.addEventListener("click", () => {
    if (esperandoAdiado && !digitandoNaFila()) {
      esperandoAdiado = false;
      void buscarEsperando();
    }
  });

  function reloadEsperando(showLoading = false) {
    if (left) return Promise.resolve();
    if (digitandoNaFila()) {
      esperandoAdiado = true;
      return Promise.resolve();
    }
    return buscarEsperando(showLoading);
  }

  function queuedNoticeMatchers(): {
    exact: Set<string>;
    prefixes: string[];
  } {
    const now = Date.now();
    const exact = new Set<string>();
    const prefixes: string[] = [];
    for (const item of preparedItems) {
      if (!isActionPending(item, now)) continue;
      if (item.sourceNoticeId) {
        if (item.sourceNoticeId.endsWith(":")) {
          prefixes.push(item.sourceNoticeId);
        } else {
          exact.add(item.sourceNoticeId);
        }
      }
      if (item.agendaProposal?.proposalId) {
        exact.add(`sug:agenda:${item.agendaProposal.proposalId}`);
      }
    }
    return { exact, prefixes };
  }

  function isNoticeQueued(
    a: Aviso,
    matchers: { exact: Set<string>; prefixes: string[] },
  ): boolean {
    if (matchers.exact.has(a.id)) return true;
    return matchers.prefixes.some((p) => a.id.startsWith(p));
  }

  function buscarEsperando(showLoading = false) {
    if (left) return Promise.resolve();
    if (showLoading) {
      preparedLoading = true;
      preparedError = null;
      drawEsperando();
    }
    return EsperandoVoceBridge.list().then((res) => {
      if (left) return;
      const before = queuedNoticeMatchers();
      const beforeSig = `${[...before.exact].sort().join("|")}::${[...before.prefixes].sort().join("|")}`;
      preparedLoading = false;
      if (res.ok) {
        preparedItems = res.value;
        preparedError = null;
      } else {
        preparedError = res.error;
      }
      drawEsperando();
      if (view) {
        const after = queuedNoticeMatchers();
        const afterSig = `${[...after.exact].sort().join("|")}::${[...after.prefixes].sort().join("|")}`;
        if (beforeSig !== afterSig) draw();
      }
    });
  }

  function show(result: AvisosResult<AvisosView>) {
    if (left) return;
    message.clear();
    if (!result.ok) {
      message.show(result.error, { force: true });
      return;
    }
    view = result.value;
    draw();
  }

  /** Um pedido de modo: a tela só muda quando o Rust responde com o estado novo. */
  function mudarSilencio(pedido: PedidoSilencio, foco: HTMLElement) {
    void SilencioBridge.definir(pedido).then((res) => {
      if (left) return;
      if (!res.ok) {
        silenceMsg.show(res.error, { force: true });
        return;
      }
      silenceMsg.clear();
      silence = res.value;
      drawSilence();
      void reloadPrevia();
      void reload();
      foco.focus?.();
    });
  }

  function reloadSilence() {
    if (left) return Promise.resolve();
    return SilencioBridge.estado().then((res) => {
      if (left) return;
      if (!res.ok) {
        silenceMsg.show(res.error, { force: true });
        return;
      }
      silenceMsg.clear();
      silence = res.value;
      drawSilence();
    });
  }

  function drawPrevia(previa: PreviaDecisoes) {
    // focus-guard: allow (non-interactive preview list)
    clear(previaList);
    for (const linha of previa.linhas) {
      const canais =
        linha.canais.length > 0
          ? t("Channels: {channels}", { channels: linha.canais.join(", ") })
          : "";
      previaList.append(
        h(
          "li",
          { class: "av-card", "data-acao": linha.acao },
          h("strong", { text: rotuloExemplo(linha.id) }),
          " ",
          h("span", { class: "hub-note", text: t("Example") }),
          h("div", { class: "hub-note", text: textoAcao(linha) }),
          canais ? h("div", { class: "hub-note", text: canais }) : null,
          h("div", { class: "hub-note", text: linha.motivo }),
          linha.impedido
            ? h("div", {
                class: "hub-note",
                text: t("What was stopped: {text}", { text: linha.impedido }),
              })
            : null,
          linha.mudou
            ? h("div", {
                class: "hub-note",
                text: t("What changed: {text}", { text: linha.mudou }),
              })
            : null,
          linha.retorno
            ? h("div", {
                class: "hub-note",
                text: t("Windows return: {text}", { text: linha.retorno }),
              })
            : null,
        ),
      );
    }
  }

  /** Pede a prévia de novo. Só a última pergunta vale: uma resposta atrasada é descartada. */
  function reloadPrevia() {
    if (left) return Promise.resolve();
    const seq = ++previaSeq;
    return PrevisaBridge.previa().then((res) => {
      if (left || seq !== previaSeq) return;
      if (!res.ok) {
        previaMsg.show(res.error, { force: true });
        // focus-guard: allow (non-interactive preview list)
        clear(previaList);
        return;
      }
      previaMsg.clear();
      drawPrevia(res.value);
    });
  }

  /** Pede o horário que os dois inputs mostram. Campo vazio não vai ao Rust; o resto a regra decide. */
  function pedirHorarioDosCampos() {
    const inicioMin = minutosDoDia(scheduleStart.value);
    const fimMin = minutosDoDia(scheduleEnd.value);
    if (inicioMin === null || fimMin === null) {
      const invalidControls: HTMLElement[] = [];
      if (inicioMin === null) invalidControls.push(scheduleStart);
      if (fimMin === null) invalidControls.push(scheduleEnd);
      silenceMsg.show(t("Choose both times of the quiet schedule."), {
        force: true,
        controls: invalidControls,
        focusFirst: true,
        clearOnInput: true,
      });
      return;
    }
    mudarSilencio({ modo: "horario", inicioMin, fimMin }, scheduleHeading);
  }

  function drawSchedule(s: EstadoSilencio) {
    redrawPreservingFocus(scheduleBody, () => {
      const inicio = s.horarioInicioMin;
      const fim = s.horarioFimMin;
      if (inicio !== null && fim !== null) {
        scheduleStatus.textContent = t(
          "Quiet schedule from {start} until {end}.",
          {
            start: hhmmDeMinutos(inicio),
            end: hhmmDeMinutos(fim),
          },
        );
        scheduleStart.value = hhmmDeMinutos(inicio);
        scheduleEnd.value = hhmmDeMinutos(fim);
        scheduleBody.append(
          button(
            t("Save quiet schedule"),
            pedirHorarioDosCampos,
            "primary",
            true,
          ),
          button(
            t("Turn off quiet schedule"),
            () =>
              mudarSilencio(
                { modo: "horario", inicioMin: null, fimMin: null },
                scheduleHeading,
              ),
            "",
            true,
          ),
        );
      } else {
        scheduleStatus.textContent = t("No quiet schedule is set.");
        scheduleBody.append(
          button(
            t("Turn on quiet schedule"),
            pedirHorarioDosCampos,
            "primary",
            true,
          ),
        );
      }
    });
  }

  function drawSilence() {
    if (!silence) return;
    const s = silence;
    silenceConfirm.close(false);
    const agora = Date.now();
    drawSchedule(s);

    redrawPreservingFocus(focusBody, () => {
      if (concentracaoAtiva(s, agora)) {
        focusStatus.textContent = t("Focus until {time}", {
          time: horaMinuto(s.concentracaoAteMs ?? agora),
        });
        focusBody.append(
          button(
            t("End focus"),
            () =>
              mudarSilencio(
                { modo: "concentracao", ateMs: null },
                focusHeading,
              ),
            "",
            true,
          ),
        );
      } else {
        focusStatus.textContent = t("No focus time is on.");
        const opcoes: [string, number][] = [
          [t("30 min"), 30 * 60_000],
          [t("1 h"), 60 * 60_000],
          [t("2 h"), 2 * 60 * 60_000],
          [t("Until I turn it off"), CONCENTRACAO_ATE_DESLIGAR_MS],
        ];
        for (const [label, duracao] of opcoes)
          focusBody.append(
            contextualButton(
              label,
              t("Focus time"),
              () =>
                mudarSilencio(
                  { modo: "concentracao", ateMs: Date.now() + duracao },
                  focusHeading,
                ),
              "",
              true,
            ),
          );
      }
    });

    privateStatus.textContent = s.privado
      ? t("Private mode is on.")
      : t("Private mode is off.");
    redrawPreservingFocus(privateBody, () => {
      privateBody.append(
        button(
          s.privado ? t("Turn off private mode") : t("Turn on private mode"),
          () =>
            mudarSilencio(
              { modo: "privado", ligado: !s.privado },
              privateHeading,
            ),
          "",
          true,
        ),
      );
    });

    pauseStatus.textContent = s.pausaGlobal
      ? t("Global pause is on.")
      : t("Global pause is off.");
    redrawPreservingFocus(pauseBody, () => {
      if (s.pausaGlobal) {
        // Desligar não pede confirmação: só ligar a pausa descarta avisos.
        pauseBody.append(
          button(
            t("Turn off global pause"),
            () =>
              mudarSilencio(
                { modo: "pausaGlobal", ligada: false },
                pauseHeading,
              ),
            "",
            true,
          ),
        );
      } else {
        // Ligar pede dois cliques: este abre a confirmação, o segundo ("Confirmar pausa") grava.
        const turnOn: HTMLButtonElement = button(
          t("Turn on global pause"),
          () =>
            silenceConfirm.open({
              message: t(
                "Pause all notices, routines and active desktop actions? Notices that arrive while it is on are discarded.",
              ),
              trigger: turnOn,
              host: pauseConfirmSlot,
              confirmLabel: t("Confirm pause"),
              onConfirm: () =>
                mudarSilencio(
                  { modo: "pausaGlobal", ligada: true },
                  pauseHeading,
                ),
            }),
          "",
          true,
        );
        pauseBody.append(turnOn);
      }
    });

    heldNote.textContent = t("Held by silence: {count}", {
      count: String(s.retidos),
    });

    const summaryParts: string[] = [];
    if (s.pausaGlobal) {
      summaryParts.push(t("Global pause is on."));
    } else if (concentracaoAtiva(s, agora)) {
      summaryParts.push(
        t("Focus until {time}", {
          time: horaMinuto(s.concentracaoAteMs ?? agora),
        }),
      );
    } else if (s.horarioInicioMin !== null && s.horarioFimMin !== null) {
      summaryParts.push(
        t("Quiet schedule from {start} until {end}.", {
          start: hhmmDeMinutos(s.horarioInicioMin),
          end: hhmmDeMinutos(s.horarioFimMin),
        }),
      );
    } else {
      summaryParts.push(t("Silence is off."));
    }
    if (s.privado) summaryParts.push(t("Private mode is on."));
    if (s.retidos > 0) {
      summaryParts.push(
        t("Held by silence: {count}", { count: String(s.retidos) }),
      );
    }
    silenceSummaryText.textContent = summaryParts.join(" · ");
    redrawPreservingFocus(silenceSummaryActions, () => {
      const focusToggleBtn = concentracaoAtiva(s, agora)
        ? button(
            t("End focus"),
            () =>
              mudarSilencio(
                { modo: "concentracao", ateMs: null },
                toggleDrawerBtn,
              ),
            "",
            true,
          )
        : button(
            t("Focus 30 min"),
            () =>
              mudarSilencio(
                { modo: "concentracao", ateMs: Date.now() + 30 * 60_000 },
                toggleDrawerBtn,
              ),
            "",
            true,
          );
      focusToggleBtn.setAttribute(
        "data-focus-key",
        "avisos-silence-focus-toggle",
      );
      silenceSummaryActions.append(focusToggleBtn, toggleDrawerBtn);
    });
  }

  function noticeCard(a: Aviso): HTMLElement {
    const title = avisoTitle(a);
    const context = a.text ? `${title} — ${a.text}` : title;
    const actions = h("div", { class: "av-actions" });
    const feedbackSlot = h("div", { class: "av-feedback" });
    if (a.kind === "waiting") {
      const openBoardBtn = contextualButton(
        t("Open the board"),
        context,
        () => {
          void Bridge.proativoRegistrar("waiting", "clicou");
          ctx.navigate("kanban");
        },
        "primary",
        true,
      );
      openBoardBtn.setAttribute("data-focus-key", `aviso-${a.id}-primary`);
      actions.append(openBoardBtn);
    }
    if (a.kind === "followUp") {
      const isEmail = a.channel === "email";
      const followBtn = button(
        t("Follow up"),
        () =>
          void AvisosBridge.followUpDraft(a.id).then((res) => {
            show(res);
            if (left || !res.ok) return;
            if (isEmail) {
              preparedFeedback =
                "Rascunho salvo na sua conta pessoal para revisão. Nada foi enviado.";
              drawEsperando();
              void reloadEsperando();
            } else {
              ctx.navigate("kanban");
            }
          }),
        "primary",
        true,
      );
      followBtn.setAttribute("data-focus-key", `aviso-${a.id}-primary`);
      actions.append(followBtn);
    }
    if (a.kind === "suggestion" && a.sub === "agenda") {
      const agendaBtn = contextualButton(
        t("Open the Agenda"),
        context,
        () => {
          void Bridge.proativoRegistrar("suggestion", "clicou");
          ctx.navigate("agenda");
        },
        "primary",
        true,
      );
      agendaBtn.setAttribute("data-focus-key", `aviso-${a.id}-primary`);
      actions.append(agendaBtn);
    }
    if (a.kind === "suggestion" && a.sub === "rotina") {
      const routineBtn = button(
        t("Create routine"),
        () =>
          void AvisosBridge.proposeRoutine(a.id).then((res) => {
            show(res);
            if (res.ok) ctx.navigate("avisos");
          }),
        "primary",
        true,
      );
      routineBtn.setAttribute("data-focus-key", `aviso-${a.id}-primary`);
      actions.append(routineBtn);
    }
    if (a.kind === "promise") {
      const promiseBtn = contextualButton(
        "Ver promessa",
        context,
        () => {
          void Bridge.proativoRegistrar("promise", "clicou");
          if (a.promiseId) {
            focusPromise(a.promiseId);
          } else {
            const firstPromise = getFocusable(promisesBox)[0];
            if (firstPromise) {
              scrollIntoViewRespectingMotion(firstPromise, { block: "center" });
              firstPromise.focus?.();
            }
          }
        },
        "primary",
        true,
      );
      promiseBtn.setAttribute("data-focus-key", `aviso-${a.id}-primary`);
      actions.append(promiseBtn);
    }
    const hasFeedbackDisclosure =
      a.kind === "waiting" ||
      a.kind === "followUp" ||
      a.kind === "suggestion" ||
      a.kind === "promise";
    const focusFirstFeedback = () =>
      (
        feedbackSlot.querySelectorAll("button")[0] as HTMLElement | undefined
      )?.focus?.();
    const closeFeedback = (restoreFocus = true) => {
      if (feedbackSlot.childNodes.length === 0) return;
      // focus-guard: allow (disclosure close restores trigger focus)
      clear(feedbackSlot);
      if (hasFeedbackDisclosure) {
        setExpanded(notUsefulBtn, false, { controls: feedbackSlot });
      }
      if (restoreFocus) notUsefulBtn.focus?.();
    };
    const notUsefulBtn = contextualButton(
      "Não foi útil",
      context,
      () => {
        if (feedbackSlot.childNodes.length > 0) {
          closeFeedback();
          return;
        }
        if (a.kind === "waiting") {
          feedbackSlot.append(
            h(
              "div",
              { class: "av-actions" },
              contextualButton(
                "Não avisar mais sobre esta conversa",
                context,
                () => void AvisosBridge.feedback(a.id, "muteChat").then(show),
                "",
                true,
              ),
              contextualButton(
                "Esperar mais antes de avisar",
                context,
                () => void AvisosBridge.feedback(a.id, "waitMore").then(show),
                "",
                true,
              ),
              contextualButton(
                t("Cancel"),
                context,
                () => closeFeedback(),
                "",
                true,
              ),
            ),
          );
          setExpanded(notUsefulBtn, true, { controls: feedbackSlot });
          focusFirstFeedback();
          return;
        }
        if (a.kind === "followUp") {
          feedbackSlot.append(
            h(
              "div",
              { class: "av-actions" },
              button(
                "Não avisar mais sobre esta conversa",
                () => void AvisosBridge.feedback(a.id, "muteChat").then(show),
                "",
                true,
              ),
              button(
                "Apenas este aviso",
                () => void AvisosBridge.feedback(a.id, "notUseful").then(show),
                "",
                true,
              ),
              button(t("Cancel"), () => closeFeedback(), "", true),
            ),
          );
          setExpanded(notUsefulBtn, true, { controls: feedbackSlot });
          focusFirstFeedback();
          return;
        }
        if (a.kind === "suggestion") {
          const label =
            a.sub === "agenda"
              ? "Não avisar mais sobre sugestões de agenda"
              : "Não avisar mais sobre sugestões de rotina";
          feedbackSlot.append(
            h(
              "div",
              { class: "av-actions" },
              contextualButton(
                label,
                context,
                () =>
                  void AvisosBridge.feedback(a.id, "muteSuggestion").then(show),
                "",
                true,
              ),
              contextualButton(
                t("Cancel"),
                context,
                () => closeFeedback(),
                "",
                true,
              ),
            ),
          );
          setExpanded(notUsefulBtn, true, { controls: feedbackSlot });
          focusFirstFeedback();
          return;
        }
        if (a.kind === "promise") {
          feedbackSlot.append(
            h(
              "div",
              { class: "av-actions" },
              contextualButton(
                "Não avisar mais sobre esta conversa",
                context,
                () => void AvisosBridge.feedback(a.id, "muteChat").then(show),
                "",
                true,
              ),
              contextualButton(
                t("Cancel"),
                context,
                () => closeFeedback(),
                "",
                true,
              ),
            ),
          );
          setExpanded(notUsefulBtn, true, { controls: feedbackSlot });
          focusFirstFeedback();
          return;
        }
        void AvisosBridge.feedback(a.id, "notUseful").then(show);
      },
      "",
      true,
    );
    if (hasFeedbackDisclosure) {
      setExpanded(notUsefulBtn, false, {
        controls: feedbackSlot,
        controlsIdPrefix: "av-feedback",
      });
      feedbackSlot.addEventListener("keydown", (e) => {
        if ((e as KeyboardEvent).key === "Escape") {
          e.preventDefault();
          e.stopPropagation();
          closeFeedback(true);
        }
      });
    }
    notUsefulBtn.setAttribute("data-focus-key", `aviso-${a.id}-not-useful`);
    const usefulBtn = contextualButton(
      "Útil",
      context,
      () => void AvisosBridge.feedback(a.id, "useful").then(show),
      "",
      true,
    );
    usefulBtn.setAttribute("data-focus-key", `aviso-${a.id}-useful`);
    const dismissBtn = contextualButton(
      t("Dismiss"),
      context,
      () => void AvisosBridge.dismiss(a.id).then(show),
      "",
      true,
    );
    dismissBtn.setAttribute("data-focus-key", `aviso-${a.id}-dismiss`);
    actions.append(usefulBtn, notUsefulBtn, dismissBtn);
    const { el: card, heading } = assistantCard(title, {
      className: "av-card",
      headingClassName: "av-title",
      attrs: { "data-kind": a.kind },
    });
    card.append(heading);
    if (a.text) card.append(h("div", { class: "av-quote", text: a.text }));
    card.append(
      h("div", { class: "hub-note", text: avisoNote(a) }),
      actions,
      feedbackSlot,
    );
    return card;
  }

  function heldCard(a: Aviso): HTMLElement {
    const title = avisoTitle(a);
    const context = a.text ? `${title} — ${a.text}` : title;
    const releaseBtn = contextualButton(
      t("Notify now"),
      context,
      () => void AvisosBridge.releaseHeld(a.id).then(show),
      "primary",
      true,
    );
    releaseBtn.setAttribute("data-focus-key", `aviso-held-${a.id}-release`);
    const actions = h("div", { class: "av-actions" }, releaseBtn);
    const { el: card, heading } = assistantCard(title, {
      className: "av-card",
      headingClassName: "av-title",
      attrs: { "data-kind": a.kind, "data-held": "true" },
    });
    card.append(heading);
    if (a.text) card.append(h("div", { class: "av-quote", text: a.text }));
    card.append(h("div", { class: "hub-note", text: avisoNote(a) }), actions);
    return card;
  }

  function promiseCard(p: PromiseCard): HTMLElement {
    const titleText = p.name
      ? t("You promised {name}", { name: p.name })
      : t("You made a promise");
    const context = p.name ? `${p.name} — ${p.said}` : p.said || titleText;
    const date = h("input", {
      type: "date",
      class: "hub-input",
      value: p.date ?? "",
      "aria-label": contextualLabel(t("Date"), context),
      "data-focus-key": `promise-${p.id}-date`,
    }) as HTMLInputElement;
    const actions = h("div", { class: "av-actions" });
    const draftSlot = h("div");
    const makeTaskBtn = contextualButton(
      t("Make it a task"),
      context,
      () => openDraft(),
      "",
      true,
    );
    setExpanded(makeTaskBtn, false, {
      controls: draftSlot,
      controlsIdPrefix: "av-draft",
    });
    const closeDraft = (restoreFocus = false) => {
      // focus-guard: allow (disclosure close restores trigger focus)
      clear(draftSlot);
      setExpanded(makeTaskBtn, false, { controls: draftSlot });
      if (restoreFocus) makeTaskBtn.focus?.();
    };
    draftSlot.addEventListener("keydown", (e) => {
      if ((e as KeyboardEvent).key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        closeDraft(true);
      }
    });
    makeTaskBtn.setAttribute("data-focus-key", `promise-${p.id}-make-task`);
    const saveDateBtn = contextualButton(
      t("Save date"),
      context,
      () => {
        if (date.value)
          void AvisosBridge.setPromiseDate(p.id, date.value).then(show);
      },
      "",
      true,
    );
    saveDateBtn.setAttribute("data-focus-key", `promise-${p.id}-save-date`);
    const doneBtn = contextualButton(
      t("Done"),
      context,
      () => void AvisosBridge.closePromise(p.id, true).then(show),
      "primary",
      true,
    );
    doneBtn.setAttribute("data-focus-key", `promise-${p.id}-done`);
    const dismissPromiseBtn = contextualButton(
      t("Dismiss"),
      context,
      () => void AvisosBridge.closePromise(p.id, false).then(show),
      "",
      true,
    );
    dismissPromiseBtn.setAttribute("data-focus-key", `promise-${p.id}-dismiss`);
    const prepareReplyBtn = contextualButton(
      "Preparar resposta",
      context,
      () => {
        const isEmail = p.channel === "email";
        prepareReplyBtn.disabled = true;
        void AvisosBridge.preparePromiseReply(p.id).then((res) => {
          prepareReplyBtn.disabled = false;
          show(res);
          if (!left && res.ok) {
            preparedFeedback = isEmail
              ? "Rascunho salvo na sua conta pessoal para revisão. Nada foi enviado."
              : "Rascunho preparado para aprovação no Quadro de conversas. Nada foi enviado.";
            drawEsperando();
            void reloadEsperando();
            if (!isEmail) ctx.navigate("kanban");
          }
        });
      },
      "",
      true,
    );
    prepareReplyBtn.setAttribute("data-focus-key", `promise-${p.id}-reply`);
    actions.append(
      date,
      saveDateBtn,
      doneBtn,
      dismissPromiseBtn,
      makeTaskBtn,
      prepareReplyBtn,
    );
    const { el: card, heading } = assistantCard(titleText, {
      className: "av-card",
      headingClassName: "av-title",
      attrs: { "data-state": p.state, "data-promise-id": p.id },
    });
    card.tabIndex = -1;
    card.append(heading, h("div", { class: "hub-note", text: promiseWhen(p) }));
    for (const m of p.context)
      card.append(h("div", { class: "av-context", text: m.text }));
    card.append(
      h("div", { class: "av-quote", text: p.said }),
      actions,
      draftSlot,
    );

    // J10.4: o cartão de proposta, ali mesmo. Só o clique em "Confirm task" grava.
    function openDraft() {
      if (draftSlot.childNodes.length > 0) return;
      makeTaskBtn.setAttribute("aria-expanded", "true");
      const draft = promiseTaskDraft(p);
      const title = h("input", {
        type: "text",
        class: "hub-input",
        value: draft.title,
        "aria-label": t("Task title"),
      }) as HTMLInputElement;
      const day = h("input", {
        type: "date",
        class: "hub-input",
        value: draft.date ?? "",
        "aria-label": contextualLabel(t("Date"), context),
      }) as HTMLInputElement;
      title.value = draft.title;
      day.value = draft.date ?? "";
      const status = sectionNoticeSlot({ class: "hub-note" });
      const confirm = contextualButton(
        t("Confirm task"),
        context,
        () => {
          const text = title.value.trim();
          if (!text) {
            status.show(t("Write the task title first."), {
              force: true,
              controls: [title],
              focusFirst: true,
              clearOnInput: true,
            });
            return;
          }
          confirm.disabled = true;
          TasksBridge.confirmProposal({ text, due_date: day.value || null })
            .then(() => {
              closeDraft();
              draftSlot.append(
                statusBanner({ class: "hub-note", text: t("Task saved.") }),
              );
            })
            .catch(() => {
              confirm.disabled = false;
              status.show(t("The task was not saved."), { force: true });
            });
        },
        "primary",
        true,
      );
      const cancel = contextualButton(
        t("Cancel"),
        context,
        () => closeDraft(true),
        "",
        true,
      );
      draftSlot.append(
        h("h4", {
          class: "hub-sub-heading av-title",
          text: t("Task proposal"),
        }),
        h("div", { class: "av-actions" }, title, day),
        status.el,
        h("div", { class: "av-actions" }, confirm, cancel),
      );
      setExpanded(makeTaskBtn, true, { controls: draftSlot });
      title.focus();
    }
    return card;
  }

  function drawSettings(v: AvisosView) {
    redrawPreservingFocus(
      settingsBox,
      () => {
        const limits = h("div", { class: "av-limits" });
        for (const c of v.chats) {
          const input = h("input", {
            type: "number",
            class: "hub-input",
            min: String(MIN_HOURS),
            max: String(MAX_HOURS),
            value: String(c.hours),
            "aria-label": c.name,
            "data-focus-key": `avisos-limit-${c.chatId}`,
          }) as HTMLInputElement;
          input.addEventListener(
            "change",
            () =>
              void AvisosBridge.setLimit(
                c.chatId,
                clampHours(Number(input.value)),
              ).then(show),
          );
          limits.append(
            h(
              "label",
              { class: "av-limit" },
              h("span", { text: c.name }),
              input,
            ),
          );
        }
        if (v.chats.length > 0) {
          settingsBox.append(
            sectionHeading(t("Waiting limit per conversation"), "av-title"),
            h("div", {
              class: "hub-note",
              text: t(
                "A conversation without your reply becomes a notice after this many hours. The default is {hours}.",
                { hours: hoursLabel(v.defaultHours) },
              ),
            }),
            limits,
          );
        }
        const followupInput = h("input", {
          type: "number",
          class: "hub-input",
          min: String(MIN_FOLLOWUP_DAYS),
          max: String(MAX_FOLLOWUP_DAYS),
          value: String(v.followupDays ?? DEFAULT_FOLLOWUP_DAYS),
          "aria-label": t("Follow-up limit (days)"),
          "data-focus-key": "avisos-followup-days",
        }) as HTMLInputElement;
        followupInput.addEventListener(
          "change",
          () =>
            void AvisosBridge.setFollowupDays(
              clampFollowupDays(Number(followupInput.value)),
            ).then(show),
        );
        const openGeneralBtn = button(
          t("Open General settings"),
          () => ctx.navigate("general"),
          "",
          true,
        );
        openGeneralBtn.setAttribute("data-focus-key", "avisos-open-general");
        settingsBox.append(
          sectionHeading(t("Follow-up limit (days)"), "av-title"),
          h("div", {
            class: "hub-note",
            text: t(
              "Conversations where you sent the last message become a follow-up notice after this many days. The default is {days}.",
              {
                days: daysLabel(v.defaultFollowupDays ?? DEFAULT_FOLLOWUP_DAYS),
              },
            ),
          }),
          h("div", { class: "av-actions" }, followupInput),
          h(
            "div",
            { class: "av-actions" },
            h("span", {
              class: "hub-note",
              text: t("Manage memory and learned rules in General settings."),
            }),
            openGeneralBtn,
          ),
        );
      },
      { fallback: () => getFocusable(noticesBox)[0] ?? null },
    );
  }

  function focusPromise(promiseId: string) {
    if (left) return;
    let card: HTMLElement | null = null;
    for (const el of promisesBox.querySelectorAll("[data-promise-id]")) {
      if (el.getAttribute("data-promise-id") === promiseId) {
        card = el as HTMLElement;
        break;
      }
    }
    if (card) {
      scrollIntoViewRespectingMotion(card, { block: "center" });
      card.focus?.();
      return;
    }
    const topTarget =
      (page.firstElementChild as HTMLElement | null) ?? noticesBox;
    scrollIntoViewRespectingMotion(topTarget, { block: "start" });
    const noticesTop = noticesHeadingEl ?? getFocusable(noticesBox)[0] ?? null;
    if (noticesTop) {
      if (noticesTop.getAttribute("tabindex") === null) {
        noticesTop.tabIndex = -1;
      }
      noticesTop.focus?.();
    }
  }

  function draw() {
    if (!view) return;
    const v = view;
    brain.textContent =
      v.brain === "noQuota"
        ? t("Both subscriptions are under 10%: Lumen stopped analysing.")
        : v.isQuiet
          ? t("Quiet hours now: notices wait.")
          : "";
    brain.hidden = brain.textContent === "";
    redrawPreservingFocus(
      pausedBox,
      () => {
        pausedBox.hidden = !v.autoPaused;
        if (v.autoPaused) {
          pausedBox.append(
            autoPausedCard(() => void AvisosBridge.resume().then(show)),
          );
        }
      },
      {
        fallback: () =>
          getFocusable(noticesBox)[0] ?? getFocusable(settingsBox)[0] ?? null,
      },
    );
    redrawPreservingFocus(
      noticesBox,
      () => {
        const queued = queuedNoticeMatchers();
        const visibleAvisos = v.avisos.filter(
          (a) => !isNoticeQueued(a, queued),
        );
        noticesBox.hidden = v.avisos.length > 0 && visibleAvisos.length === 0;
        noticesHeadingEl = sectionHeading(t("Notices"), "av-title");
        noticesHeadingEl.tabIndex = -1;
        noticesBox.append(noticesHeadingEl);
        if (v.avisos.length === 0) {
          const openKanbanBtn = button(
            "Abrir Quadro de conversas",
            () => ctx.navigate("kanban"),
            "primary",
            true,
          );
          openKanbanBtn.setAttribute("data-focus-key", "avisos-empty-kanban");
          const emptyCard = emptyState(
            t("No notices right now."),
            "Quando surgir uma conversa pendente ou um lembrete importante, o aviso aparece aqui.",
            [openKanbanBtn],
          );
          emptyCard.classList.add("hub-state-compact");
          noticesBox.append(emptyCard);
        }
        for (const a of visibleAvisos) noticesBox.append(noticeCard(a));
      },
      {
        fallback: () =>
          getFocusable(promisesBox)[0] ?? getFocusable(settingsBox)[0] ?? null,
      },
    );
    redrawPreservingFocus(
      heldBox,
      () => {
        heldBox.hidden = v.held.length === 0;
        if (v.held.length > 0) {
          heldBox.append(sectionHeading(t("Held notices"), "av-title"));
          for (const a of v.held) heldBox.append(heldCard(a));
        }
      },
      {
        fallback: () =>
          getFocusable(noticesBox)[0] ??
          getFocusable(promisesBox)[0] ??
          getFocusable(settingsBox)[0] ??
          null,
      },
    );
    redrawPreservingFocus(
      promisesBox,
      () => {
        const promises = openPromises(v.promises);
        promisesBox.append(sectionHeading(t("Your promises"), "av-title"));
        if (promises.length === 0) {
          // With conversations already coming in, "connect your accounts" sent the owner to set up
          // what was already set up: the empty card only asks for a connection when there is none.
          const hasChats = v.chats.length > 0;
          const integrationsBtn = button(
            "Abrir Integrações",
            () => ctx.navigate("integrations"),
            "",
            true,
          );
          integrationsBtn.setAttribute(
            "data-focus-key",
            "promises-empty-integrations",
          );
          const emptyCard = emptyState(
            t("No promises found in your conversations."),
            hasChats
              ? "O Lumen procura promessas nas mensagens novas das suas conversas; quando achar uma, ela aparece aqui com a data."
              : "Conecte suas contas para que o Lumen identifique compromissos assumidos em conversas.",
            hasChats ? [] : [integrationsBtn],
          );
          emptyCard.classList.add("hub-state-compact");
          promisesBox.append(emptyCard);
        }
        for (const p of promises) promisesBox.append(promiseCard(p));
      },
      {
        fallback: () =>
          getFocusable(settingsBox)[0] ?? getFocusable(noticesBox)[0] ?? null,
      },
    );
    drawSettings(v);
    if (pendingPromiseFocusId) {
      const targetId = pendingPromiseFocusId;
      pendingPromiseFocusId = null;
      focusPromise(targetId);
    }
  }

  function drawPermissoes() {
    if (left) return;
    redrawPreservingFocus(
      permissoesList,
      () => {
        if (permissoes.length === 0) {
          permissoesList.append(
            h("div", {
              class: "hub-note",
              text: "Nenhuma permissão de canal carregada agora.",
            }),
          );
          return;
        }
        for (const row of permissoes) {
          const canalNome = rotuloCanalPermissao(row.canal);
          const aprovarToggle = toggle(
            row.podeAprovar ? row.aprovar : false,
            (ativo) => void alterarPermissao(row.canal, "aprovar", ativo),
            `${t("Approve")} · ${canalNome}`,
          ) as HTMLButtonElement;
          if (!row.podeAprovar) {
            aprovarToggle.disabled = true;
            aprovarToggle.setAttribute("disabled", "");
            aprovarToggle.setAttribute("aria-disabled", "true");
            aprovarToggle.title = t("Only the island and the Hub can approve.");
          }
          const recusarToggle = toggle(
            row.recusar,
            (ativo) => void alterarPermissao(row.canal, "recusar", ativo),
            `${t("Reject")} · ${canalNome}`,
          );
          const item = h(
            "div",
            {
              class: "av-context",
              "data-canal": row.canal,
            },
            cardHeading(canalNome, "av-title"),
            fieldRow(t("Approve"), aprovarToggle),
            !row.podeAprovar
              ? h("div", {
                  class: "hub-note",
                  text: t("Only the island and the Hub can approve."),
                })
              : null,
            fieldRow(t("Reject"), recusarToggle),
          );
          permissoesList.append(item);
        }
      },
      { fallback: () => getFocusable(permissoesBox)[0] ?? null },
    );
  }

  async function reloadPermissoes() {
    if (left) return;
    const seq = ++permissoesSeq;
    const res = await PermissoesBridge.listar();
    if (left || seq !== permissoesSeq) return;
    if (!res.ok) {
      permissoesMsg.show(res.error, { force: true });
      return;
    }
    if (!permissoesValidas(res.value)) {
      permissoes = [];
      drawPermissoes();
      return;
    }
    permissoesMsg.clear();
    permissoes = res.value;
    drawPermissoes();
  }

  async function alterarPermissao(
    canal: CanalPermissao,
    acao: AcaoPermissao,
    ativo: boolean,
  ) {
    if (left) return;
    const atual = permissoes.find((p) => p.canal === canal);
    if (acao === "aprovar" && ativo && atual && !atual.podeAprovar) {
      permissoesMsg.show(t("Only the island and the Hub can approve."), {
        force: true,
      });
      drawPermissoes();
      return;
    }
    const seq = ++permissoesSeq;
    const res = await PermissoesBridge.permitir(canal, acao, ativo);
    if (left || seq !== permissoesSeq) return;
    if (!res.ok) {
      permissoesMsg.show(res.error, { force: true });
      drawPermissoes();
      return;
    }
    if (!permissoesValidas(res.value)) {
      permissoesMsg.show(t("Could not save the permission."), { force: true });
      drawPermissoes();
      return;
    }
    permissoesMsg.clear();
    permissoes = res.value;
    drawPermissoes();
  }

  const reload = () => {
    if (left) return Promise.resolve();
    return AvisosBridge.view().then(show);
  };
  const unlisten = await onEvent("proativo-changed", () => {
    void reload();
    void reloadSilence();
    void reloadPermissoes();
  });
  // Um modo mudado na ilha chega aqui: o bloco Silêncio, a prévia e o banner isQuiet leem de novo.
  const unlistenSilencio = await onEvent("proativo-silencio-changed", () => {
    void reloadSilence();
    void reloadPrevia();
    void reload();
  });
  const unlistenPrepared = await onEvent("prepared-actions-changed", () => {
    void reloadEsperando();
  });
  const unlistenPromiseFocus = await onEvent<string>("promise-focus", (id) => {
    if (left || typeof id !== "string" || id.trim() === "") return;
    pendingPromiseFocusId = id;
    if (view && openPromises(view.promises).some((p) => p.id === id)) {
      const targetId = pendingPromiseFocusId;
      pendingPromiseFocusId = null;
      focusPromise(targetId);
    } else {
      void reload();
    }
  });
  ctx.onLeave = () => {
    left = true;
    unlisten();
    unlistenSilencio();
    unlistenPrepared();
    unlistenPromiseFocus();
  };
  await Promise.all([
    reload(),
    reloadEsperando(),
    reloadSilence(),
    reloadPrevia(),
    reloadPermissoes(),
  ]);
}
