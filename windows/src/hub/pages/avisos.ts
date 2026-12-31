// Página "Avisos" do Hub: silêncio (concentração, modo privado, pausa global e horário de silêncio),
// prévia das decisões com exemplos fixos e a fila "Esperando você" (ações preparadas).
// Não há timer: a página lê quando abre e quando o Rust avisa que mudou.

import {
  CONCENTRACAO_ATE_DESLIGAR_MS,
  concentracaoAtiva,
  type EstadoSilencio,
  hhmmDeMinutos,
  horaMinuto,
  minutosDoDia,
  type PedidoSilencio,
  type PreviaDecisoes,
  PrevisaBridge,
  rotuloExemplo,
  SilencioBridge,
  textoAcao,
} from "../../core/avisos";
import { emitToWindow, onEvent } from "../../core/bridge";
import {
  buildPreparedActionChatContext,
  canDismissAction,
  dispatchPreparedActionRoute,
  EsperandoVoceBridge,
  type PreparedActionView,
  type SourceFilter,
} from "../../core/esperando-voce";
import { createMemoryQueueHandlers } from "../../core/memoria";
import { State } from "../../core/state";
import { t } from "../../i18n/runtime";
import { redrawPreservingFocus } from "../../views/a11y";
import { clear, h, setExpanded } from "../../views/dom";
import { buildEsperandoVoceQueue } from "../../views/esperando-voce";
import type { HubContext } from "../shell";
import {
  anchor,
  button,
  cardHeading,
  contextualButton,
  createInlineConfirmScope,
  sectionHeading,
  sectionNoticeSlot,
} from "../ui";

export async function avisosPage(page: HTMLElement, ctx: HubContext) {
  page.append(
    ctx.hero(
      "avisos",
      t("Notices"),
      "Gerencie o silêncio, veja uma prévia de como os avisos chegam agora e revise as ações preparadas esperando o seu clique.",
      [],
      true,
    ),
  );
  const esperandoBox = anchor(
    "avisos.esperando",
    h("div", { class: "av-list" }),
  );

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

  page.append(silenceSummaryStrip, esperandoBox, silenceDrawer);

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
            onAskRadarLumen: () => {
              if (left) return;
              preparedFeedback = "O chat geral foi removido nesta versão.";
              drawEsperando();
            },
          }),
        );
      },
      {
        fallback: () => silenceSummaryActions.querySelector("button") ?? null,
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

  function buscarEsperando(showLoading = false) {
    if (left) return Promise.resolve();
    if (showLoading) {
      preparedLoading = true;
      preparedError = null;
      drawEsperando();
    }
    return EsperandoVoceBridge.list().then((res) => {
      if (left) return;
      preparedLoading = false;
      if (res.ok) {
        preparedItems = res.value;
        preparedError = null;
      } else {
        preparedError = res.error;
      }
      drawEsperando();
    });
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
                "Pause all notices? Notices that arrive while it is on are discarded.",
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

  const unlisten = await onEvent("proativo-changed", () => {
    void reloadSilence();
    void reloadPrevia();
  });
  // Um modo mudado na ilha chega aqui: o bloco Silêncio e a prévia leem de novo.
  const unlistenSilencio = await onEvent("proativo-silencio-changed", () => {
    void reloadSilence();
    void reloadPrevia();
  });
  const unlistenPrepared = await onEvent("prepared-actions-changed", () => {
    void reloadEsperando();
  });
  ctx.onLeave = () => {
    left = true;
    unlisten();
    unlistenSilencio();
    unlistenPrepared();
  };
  await Promise.all([reloadEsperando(), reloadSilence(), reloadPrevia()]);
}
