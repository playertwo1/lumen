// Dedicated four-step first-run onboarding page ("Primeiros passos") inside
// the Lumen Hub main panel. Resumable, 100% local-first, and WCAG 2.2 AA
// accessible with live dictation/model reactivity and clean mic teardown.

import { onEvent } from "../../core/bridge";
import {
  type FlowPrefs,
  type FlowStatus,
  type ModelsStatus,
  dictationModel,
  flowKeyId,
} from "../../core/flow";
import { announce, liveBannerSlot } from "../../core/live-region";
import { t } from "../../i18n/runtime";
import { preserveFocusAroundRedraw } from "../../views/a11y";
import { clear, h } from "../../views/dom";
import {
  type MicTestController,
  createDictationTestBox,
  createMicTestControl,
  hasMicTested,
} from "../mic-sandbox";
import {
  ONBOARDING_STEPS,
  type OnboardingStepId,
  completeOnboarding,
  isDictationSetupComplete,
  markOnboardingStepCompleted,
  readOnboardingState,
  resolveResumeStep,
  setOnboardingCurrentStep,
  skipOnboarding,
} from "../onboarding-state";
import type { HubContext, PageId } from "../shell";
import { button, icon, keyLabel, select, toggle } from "../ui";
import { modelsControl } from "./flowsettings";

interface StepMeta {
  id: OnboardingStepId;
  index: number;
  label: string;
}

const STEP_META: readonly StepMeta[] = [
  { id: "welcome", index: 1, label: "Boas-vindas" },
  { id: "dictation", index: 2, label: "Ditado local" },
  { id: "voice", index: 3, label: "Testar voz" },
  { id: "workflow", index: 4, label: "Primeiro fluxo" },
];

function stepMeta(id: OnboardingStepId): StepMeta {
  return STEP_META.find((s) => s.id === id) ?? STEP_META[0];
}

export async function onboardingPage(
  container: HTMLElement,
  ctx: HubContext,
): Promise<void> {
  let state = readOnboardingState();
  let activeStep: OnboardingStepId = resolveResumeStep(state, ctx.status);
  let activeMicTest: MicTestController | null = null;
  let refreshActiveStepStatus:
    | ((merged: {
        prefs: FlowPrefs;
        models?: ModelsStatus;
        platform: FlowStatus["platform"];
      }) => void)
    | null = null;
  let left = false;

  const syncLiveCompletion = () => {
    const dictationReady = isDictationSetupComplete(ctx.status);
    if (dictationReady && !state.completedSteps.includes("dictation")) {
      state = markOnboardingStepCompleted("dictation");
    }
    if (hasMicTested() && !state.completedSteps.includes("voice")) {
      state = markOnboardingStepCompleted("voice");
    }
  };
  syncLiveCompletion();

  const isStepDone = (id: OnboardingStepId): boolean => {
    if (id === "dictation") {
      return (
        state.completedSteps.includes("dictation") ||
        isDictationSetupComplete(ctx.status)
      );
    }
    if (id === "voice") {
      return state.completedSteps.includes("voice") || hasMicTested();
    }
    return state.completedSteps.includes(id);
  };

  const stopActiveMicTest = () => {
    if (activeMicTest?.isTesting()) {
      void activeMicTest.stop();
    }
    activeMicTest = null;
  };

  const onSkipAll = () => {
    stopActiveMicTest();
    state = skipOnboarding();
    announce(
      "Guia pulado. Você pode reabrir em Geral ou pela paleta de comandos.",
      { politeness: "polite" },
    );
    ctx.navigate("kanban");
  };

  const finishAndOpen = (target: PageId) => {
    stopActiveMicTest();
    state = completeOnboarding();
    announce("Configuração inicial concluída.", { politeness: "polite" });
    ctx.navigate(target);
  };

  const stepperList = h("ol", { class: "ob-stepper" });
  const stepperNav = h(
    "nav",
    {
      class: "ob-stepper-nav",
      "aria-label": "Etapas de configuração inicial",
    },
    stepperList,
  );

  const cardEl = h("section", {
    class: "ob-card",
    "aria-label": "Configuração guiada",
  });

  const skipHeaderBtn = button("Pular por agora", onSkipAll, "");
  skipHeaderBtn.classList.add("ob-skip-btn");

  const header = h(
    "header",
    { class: "ob-header" },
    h("h1", { class: "ob-title", text: "Primeiros passos" }),
    skipHeaderBtn,
  );

  const pageEl = h(
    "div",
    { class: "ob-page" },
    h("div", { class: "ob-top" }, header, stepperNav),
    h("div", { class: "ob-center" }, cardEl),
  );

  const goToStep = (
    nextStep: OnboardingStepId,
    opts: { announceStep?: boolean; focusHeading?: boolean } = {},
  ) => {
    stopActiveMicTest();
    activeStep = nextStep;
    state = setOnboardingCurrentStep(nextStep);
    renderStepper();
    renderCard();
    const meta = stepMeta(nextStep);
    if (opts.announceStep) {
      announce(`Etapa ${meta.index} de 4: ${meta.label}`, {
        politeness: "polite",
      });
    }
    if (opts.focusHeading) {
      const heading = cardEl.querySelector("h2") as HTMLElement | null;
      if (heading) {
        heading.setAttribute("tabindex", "-1");
        heading.focus?.({ preventScroll: true });
      }
    }
  };

  const renderStepper = () => {
    preserveFocusAroundRedraw(stepperList, () => {
      clear(stepperList);
      for (const meta of STEP_META) {
        const isActive = meta.id === activeStep;
        const done = isStepDone(meta.id);
        const badge = h("span", {
          class: done
            ? "ob-step-badge is-done"
            : isActive
              ? "ob-step-badge is-active"
              : "ob-step-badge",
          "aria-hidden": "true",
        });
        if (done) {
          badge.append(icon("check"));
        } else {
          badge.textContent = String(meta.index);
        }

        const stepBtn = h(
          "button",
          {
            type: "button",
            class: [
              "ob-step",
              isActive ? "is-active" : "",
              done ? "is-done" : "",
            ]
              .filter(Boolean)
              .join(" "),
            "data-focus-key": `onboarding-step-${meta.id}`,
            "data-onboarding-step": meta.id,
            "data-done": String(done),
            ...(isActive ? { "aria-current": "step" } : {}),
            onclick: () => {
              if (meta.id !== activeStep) {
                goToStep(meta.id, { announceStep: true, focusHeading: true });
              }
            },
          },
          badge,
          h("span", { class: "ob-step-label", text: meta.label }),
        );

        stepperList.append(h("li", { class: "ob-step-item" }, stepBtn));
      }
    });
  };

  const renderWelcomeStep = (): HTMLElement => {
    const pillars = h(
      "div",
      { class: "ob-pillars" },
      h(
        "div",
        { class: "ob-pillar" },
        h(
          "span",
          { class: "ob-pillar-icon", "aria-hidden": "true" },
          icon("lock"),
        ),
        h(
          "div",
          { class: "ob-pillar-copy" },
          h("div", {
            class: "ob-pillar-title",
            text: "100% local e privado",
          }),
          h("p", {
            class: "ob-pillar-detail",
            text: "Áudio, notas e tarefas ficam no seu PC. Zero telemetria.",
          }),
        ),
      ),
      h(
        "div",
        { class: "ob-pillar" },
        h(
          "span",
          { class: "ob-pillar-icon", "aria-hidden": "true" },
          icon("mic"),
        ),
        h(
          "div",
          { class: "ob-pillar-copy" },
          h("div", {
            class: "ob-pillar-title",
            text: "Ditado offline com Whisper",
          }),
          h("p", {
            class: "ob-pillar-detail",
            text: "Transcreva sua voz em qualquer janela sem enviar áudio para a nuvem.",
          }),
        ),
      ),
      h(
        "div",
        { class: "ob-pillar" },
        h(
          "span",
          { class: "ob-pillar-icon", "aria-hidden": "true" },
          icon("columns"),
        ),
        h(
          "div",
          { class: "ob-pillar-copy" },
          h("div", {
            class: "ob-pillar-title",
            text: "Controle explícito",
          }),
          h("p", {
            class: "ob-pillar-detail",
            text: "Nada é baixado ou conectado sem o seu clique. Você pode pular qualquer etapa.",
          }),
        ),
      ),
    );

    const body = h(
      "div",
      { class: "ob-card-body ob-welcome-body" },
      h("h2", {
        class: "ob-card-heading",
        text: "Bem-vindo ao Lumen",
      }),
      h("p", {
        class: "ob-card-lead",
        text: "Prepare o ditado local, teste seu microfone e escolha por onde começar no Hub. Todo o progresso fica salvo localmente.",
      }),
      pillars,
    );

    const startBtn = button(
      "Começar",
      () => {
        state = markOnboardingStepCompleted("welcome");
        goToStep("dictation", { announceStep: true, focusHeading: true });
      },
      "primary",
    );

    const footer = h(
      "div",
      { class: "ob-card-footer ob-card-footer--end" },
      startBtn,
    );
    return h(
      "div",
      { class: "ob-step-panel", "data-step-panel": "welcome" },
      body,
      footer,
    );
  };

  const renderDictationStep = (): HTMLElement => {
    const status = ctx.status;
    const keyText = keyLabel(flowKeyId(status.prefs), status.platform);
    const whisperMb = status.models?.whisperMb ?? 1066;

    const mics: [string, string][] = [
      ["", t("System default")],
      ...status.mics.map((m): [string, string] => [m.name, m.name]),
    ];
    if (status.prefs.mic && !mics.some(([id]) => id === status.prefs.mic)) {
      mics.push([status.prefs.mic, status.prefs.mic]);
    }
    let selectedMic = status.prefs.mic;
    const micTest = createMicTestControl(
      ctx,
      () => selectedMic,
      () => {
        if (left) return;
        syncLiveCompletion();
        renderStepper();
      },
    );
    activeMicTest = micTest;

    const prefsError = liveBannerSlot({
      class: "hub-note ac-error ob-prefs-error",
      politeness: "assertive",
      hideWhenEmpty: true,
    });

    const enableSwitch = toggle(
      status.prefs.enabled,
      (on) => {
        prefsError.clear();
        void ctx
          .setPrefs((p) => {
            p.enabled = on;
          })
          .then(() => {
            if (left) return;
            syncLiveCompletion();
            renderStepper();
          })
          .catch(() => {
            if (left) return;
            const currentEnabled = ctx.status.prefs.enabled;
            enableSwitch.classList.toggle("on", currentEnabled);
            enableSwitch.setAttribute("aria-checked", String(currentEnabled));
            prefsError.show(
              "Não foi possível salvar a preferência de ditado. Tente novamente.",
              { force: true },
            );
          });
      },
      "Ativar ditado",
    );

    const micSelect = select(
      mics,
      status.prefs.mic,
      (mic) => {
        prefsError.clear();
        selectedMic = mic;
        void ctx
          .setPrefs((p) => {
            p.mic = mic;
          })
          .then(() => {
            if (left) return;
            return micTest.restartIfTesting(mic);
          })
          .catch(() => {
            if (left) return;
            const currentMic = ctx.status.prefs.mic;
            selectedMic = currentMic;
            micSelect.value = currentMic;
            prefsError.show(
              "Não foi possível salvar o microfone selecionado. Tente novamente.",
              { force: true },
            );
          });
      },
      t("Microphone"),
    );
    micSelect.classList.add("ob-mic-select");

    const modelControls = modelsControl(
      ctx,
      () => {
        if (left) return;
        syncLiveCompletion();
        renderStepper();
      },
      "whisper",
      { downloadKind: "", downloadLabel: "Baixar modelo" },
    );

    const leftCol = h(
      "div",
      { class: "ob-split-col ob-split-left" },
      h("h2", { class: "ob-card-heading", text: "Configurar ditado local" }),
      h(
        "div",
        { class: "ob-field-list" },
        h(
          "div",
          { class: "ob-control-row" },
          h("span", { class: "ob-control-label", text: "Ativar ditado" }),
          enableSwitch,
        ),
        h(
          "div",
          { class: "ob-control-stack" },
          h("label", {
            class: "ob-stack-label",
            text: t("Microphone"),
          }),
          micSelect,
        ),
        h(
          "div",
          { class: "ob-control-row ob-model-row" },
          h(
            "div",
            { class: "ob-model-copy" },
            h("div", {
              class: "ob-model-title",
              text: "Whisper Large v3 Turbo",
            }),
            h("div", {
              class: "ob-model-meta",
              text: `${whisperMb} MB · Offline no seu PC`,
            }),
          ),
          h("div", { class: "ob-model-action" }, modelControls),
        ),
        prefsError.el,
      ),
    );

    const privacyCallout = h(
      "div",
      { class: "ob-privacy-box" },
      h(
        "span",
        { class: "ob-privacy-icon", "aria-hidden": "true" },
        icon("lock"),
      ),
      h("p", {
        class: "ob-privacy-text",
        text: "Áudio transcrito localmente. Zero telemetria.",
      }),
    );

    const shortcutBadge = h("kbd", {
      class: "ob-key-badge",
      text: keyText,
    });

    const rightCol = h(
      "div",
      { class: "ob-split-col ob-split-right" },
      privacyCallout,
      h(
        "div",
        { class: "ob-meter-block" },
        h(
          "div",
          { class: "ob-meter-header" },
          h("span", { class: "ob-stack-label", text: "Nível de entrada" }),
          shortcutBadge,
        ),
        micTest.el,
      ),
    );

    const splitGrid = h("div", { class: "ob-split-grid" }, leftCol, rightCol);

    const backBtn = button("Voltar", () => {
      goToStep("welcome", { announceStep: true, focusHeading: true });
    });
    const skipStepBtn = button(
      "Pular etapa",
      () => {
        goToStep("voice", { announceStep: true, focusHeading: true });
      },
      "subtle",
    );
    const continueBtn = button(
      "Continuar",
      () => {
        if (isDictationSetupComplete(ctx.status)) {
          state = markOnboardingStepCompleted("dictation");
        }
        goToStep("voice", { announceStep: true, focusHeading: true });
      },
      "primary",
    );

    const footer = h(
      "div",
      { class: "ob-card-footer" },
      backBtn,
      h("div", { class: "ob-footer-actions" }, skipStepBtn, continueBtn),
    );

    return h(
      "div",
      { class: "ob-step-panel", "data-step-panel": "dictation" },
      splitGrid,
      footer,
    );
  };

  const renderVoiceStep = (): HTMLElement => {
    const status = ctx.status;
    const keyText = keyLabel(flowKeyId(status.prefs), status.platform);
    const ready = isDictationSetupComplete(status);
    const testedNote = h("div", {
      class: hasMicTested() ? "ob-test-status is-done" : "ob-test-status",
      text: hasMicTested()
        ? "Microfone testado localmente."
        : "Clique em Testar microfone ou dite uma frase abaixo.",
    });

    const markVoiceTestedUI = () => {
      if (hasMicTested()) {
        state = markOnboardingStepCompleted("voice");
        testedNote.classList.add("is-done");
        testedNote.textContent = "Microfone testado localmente.";
        renderStepper();
      }
    };

    const micTest = createMicTestControl(
      ctx,
      () => ctx.status.prefs.mic,
      () => {
        if (!left) markVoiceTestedUI();
      },
    );
    activeMicTest = micTest;
    const testBox = createDictationTestBox(keyText);

    testBox.textarea.addEventListener("input", markVoiceTestedUI);

    const readinessHint = h(
      "div",
      {
        class: "ob-inline-hint",
        ...(ready ? { hidden: true, style: "display:none" } : {}),
      },
      h("span", {
        text: "Ditado ou modelo offline ainda não estão prontos. Você pode testar o microfone agora ou voltar para concluir o download depois.",
      }),
      button(
        "Voltar para Ditado local",
        () => goToStep("dictation", { announceStep: true, focusHeading: true }),
        "subtle",
        true,
      ),
    );
    if (ready) {
      readinessHint.hidden = true;
      readinessHint.style.display = "none";
    }

    const headingEl = h("h2", {
      class: "ob-card-heading",
      text: "Testar microfone e atalho",
    });

    refreshActiveStepStatus = (merged) => {
      const nextReady = isDictationSetupComplete(merged);
      const wasVisible = !readinessHint.hidden;
      const activeEl = document.activeElement as HTMLElement | null;
      const focusInsideHint = Boolean(
        activeEl && readinessHint.contains(activeEl),
      );
      readinessHint.hidden = nextReady;
      readinessHint.style.display = nextReady ? "none" : "";
      if (wasVisible && nextReady && focusInsideHint) {
        headingEl.setAttribute("tabindex", "-1");
        if (typeof headingEl.focus === "function") {
          headingEl.focus({ preventScroll: true });
        } else {
          const micBtn = micTest.el.querySelector(
            "button",
          ) as HTMLElement | null;
          micBtn?.focus?.({ preventScroll: true });
        }
      }
    };

    const body = h(
      "div",
      { class: "ob-card-body ob-voice-body" },
      h(
        "div",
        { class: "ob-voice-head" },
        headingEl,
        h("kbd", { class: "ob-key-badge", text: keyText }),
      ),
      h("p", {
        class: "ob-card-lead",
        text: `Verifique o nível de entrada do microfone e segure ${keyText} para ditar uma frase de teste sem sair do Hub.`,
      }),
      readinessHint,
      h("div", { class: "ob-voice-sandbox" }, micTest.el, testBox.el),
      testedNote,
    );

    const backBtn = button("Voltar", () => {
      goToStep("dictation", { announceStep: true, focusHeading: true });
    });
    const skipStepBtn = button(
      "Pular etapa",
      () => {
        goToStep("workflow", { announceStep: true, focusHeading: true });
      },
      "subtle",
    );
    const continueBtn = button(
      "Continuar",
      () => {
        if (hasMicTested()) {
          state = markOnboardingStepCompleted("voice");
        }
        goToStep("workflow", { announceStep: true, focusHeading: true });
      },
      "primary",
    );

    const footer = h(
      "div",
      { class: "ob-card-footer" },
      backBtn,
      h("div", { class: "ob-footer-actions" }, skipStepBtn, continueBtn),
    );

    return h(
      "div",
      { class: "ob-step-panel", "data-step-panel": "voice" },
      body,
      footer,
    );
  };

  const renderWorkflowStep = (): HTMLElement => {
    const workflows: {
      page: PageId;
      iconName: string;
      title: string;
      detail: string;
      cta: string;
    }[] = [
      {
        page: "tasks",
        iconName: "check",
        title: "Tarefas",
        detail:
          "Capture e organize pendências locais com confirmação explícita.",
        cta: "Abrir Tarefas",
      },
      {
        page: "notes",
        iconName: "record",
        title: "Anotador",
        detail: "Grave reuniões e ideias com transcrição local no seu PC.",
        cta: "Abrir Anotador",
      },
      {
        page: "integrations",
        iconName: "puzzle",
        title: "Integrações",
        detail: "Conecte E-mail, WhatsApp ou ferramentas quando quiser.",
        cta: "Abrir Integrações",
      },
    ];

    const grid = h("div", { class: "ob-workflow-grid" });
    for (const wf of workflows) {
      grid.append(
        h(
          "div",
          { class: "ob-workflow-item" },
          h(
            "div",
            { class: "ob-workflow-copy" },
            h(
              "span",
              { class: "ob-pillar-icon", "aria-hidden": "true" },
              icon(wf.iconName),
            ),
            h(
              "div",
              { class: "ob-pillar-copy" },
              h("div", { class: "ob-pillar-title", text: wf.title }),
              h("p", { class: "ob-pillar-detail", text: wf.detail }),
            ),
          ),
          button(wf.cta, () => finishAndOpen(wf.page), "", true),
        ),
      );
    }

    const body = h(
      "div",
      { class: "ob-card-body ob-workflow-body" },
      h("h2", {
        class: "ob-card-heading",
        text: "Escolha seu primeiro fluxo",
      }),
      h("p", {
        class: "ob-card-lead",
        text: "Comece direto por uma das áreas principais do Lumen ou vá para o Quadro de conversas no Hub.",
      }),
      grid,
    );

    const backBtn = button("Voltar", () => {
      goToStep("voice", { announceStep: true, focusHeading: true });
    });
    const hubBtn = button(
      "Ir para o Hub",
      () => finishAndOpen("kanban"),
      "primary",
    );

    const footer = h("div", { class: "ob-card-footer" }, backBtn, hubBtn);

    return h(
      "div",
      { class: "ob-step-panel", "data-step-panel": "workflow" },
      body,
      footer,
    );
  };

  const renderCard = () => {
    refreshActiveStepStatus = null;
    clear(cardEl);
    if (activeStep === "welcome") {
      cardEl.append(renderWelcomeStep());
    } else if (activeStep === "dictation") {
      cardEl.append(renderDictationStep());
    } else if (activeStep === "voice") {
      cardEl.append(renderVoiceStep());
    } else {
      cardEl.append(renderWorkflowStep());
    }
  };

  renderStepper();
  renderCard();
  container.append(pageEl);

  const handleStatusChange = (nextStatus?: {
    prefs?: FlowPrefs;
    models?: ModelsStatus;
  }) => {
    if (left) return;
    const merged = {
      prefs: nextStatus?.prefs ?? ctx.status.prefs,
      models: nextStatus?.models ?? ctx.status.models,
      platform: ctx.status.platform,
    };
    const modelState = dictationModel(merged).state;
    if (merged.prefs.enabled && modelState === "ready") {
      if (!state.completedSteps.includes("dictation")) {
        state = markOnboardingStepCompleted("dictation");
      }
    }
    renderStepper();
    refreshActiveStepStatus?.(merged);
  };

  const offPrefs = await onEvent<FlowPrefs>("flow-prefs", (prefs) => {
    handleStatusChange({ prefs });
  });
  const offModels = await onEvent<ModelsStatus>("speech-models", (models) => {
    handleStatusChange({ models });
  });

  if (left) {
    offPrefs();
    offModels();
    return;
  }

  const prevLeave = ctx.onLeave;
  ctx.onLeave = () => {
    left = true;
    stopActiveMicTest();
    offPrefs();
    offModels();
    prevLeave?.();
  };
}

export { ONBOARDING_STEPS };
