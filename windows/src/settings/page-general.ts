// Notch Settings -> General page (lazy-loaded).

import { AvisosBridge, type AvisosView, ruleSentence } from "../core/avisos";
import { Bridge, type MochiAuditEntry, MochiBridge } from "../core/bridge";
import { closedIsland } from "../core/closed";
import {
  chaveCaladaInstrucao,
  horaDoBomDia,
  horaDoFecharDia,
  MAX_INSTRUCOES,
  MAX_TEXTO_INSTRUCAO,
} from "../core/falas-prefs";
import {
  alertBanner,
  announce,
  liveBannerSlot,
  statusBanner,
} from "../core/live-region";
import { HOST_OS } from "../core/pills";
import { SOUND_NAMES } from "../core/sound";
import { clampIslandZoom, ISLAND_ZOOM_MIN } from "../core/state";
import { showUserErrorInSlot, userErrorText } from "../core/user-error";
import { resetOnboardingState } from "../hub/onboarding-state";
import { memoriaSecao } from "../hub/pages/memoria";
import {
  anchor,
  button,
  contextualButton,
  createInlineConfirmScope,
  createInlineEditorScope,
  emptyState,
  sectionHeading,
  sectionNoticeSlot,
  setContextualLabel,
} from "../hub/ui";
import { LANGUAGES, LUMEN_WINDOWS, N_, t, tn } from "../i18n/runtime";
import { redrawPreservingFocus } from "../views/a11y";
import { clear, h } from "../views/dom";
import { applyLanguage, save, settingsState, toggle } from "./context";
import {
  createSettingsEventScope,
  labeledRow,
  rowLabel,
  rowLabelSpacer,
  setSwitch,
  wireDestructiveAction,
} from "./parts";

export function generalSection(
  extraUpdateRows: HTMLElement[] = [],
  extraBackupRows: HTMLElement[] = [],
): HTMLElement {
  const volume = h("input", {
    type: "range",
    min: "0",
    max: "0.2",
    step: "0.005",
    value: String(settingsState.settings.soundVolume),
    "aria-label": t("Volume"),
  }) as HTMLInputElement;
  volume.addEventListener("input", () => {
    settingsState.settings.soundVolume = Number(volume.value);
    void save();
  });

  // Your own sounds: the folder, a reload, and how many are replaced.
  const customCount = h("span", { class: "hint" });
  const countCustom = () =>
    void Bridge.customSounds(SOUND_NAMES).then((own) => {
      const n = own?.length ?? 0;
      customCount.textContent = n > 0 ? t("{0} custom", { 0: n }) : "";
    });
  countCustom();
  const soundsFolder = h("button", {
    text: t("Open sounds folder"),
    onclick: () => void Bridge.revealSoundsFolder(),
  });
  const reloadSounds = h("button", {
    text: t("Reload sounds"),
    onclick: () =>
      void Bridge.reloadSounds().then(() =>
        window.setTimeout(countCustom, 300),
      ),
  });

  const zoomPercent = (zoom: number) => Math.round(clampIslandZoom(zoom) * 100);
  const zoomSlider = h("input", {
    type: "range",
    class: "zoom-slider",
    min: "100",
    max: "200",
    step: "5",
    value: String(zoomPercent(settingsState.settings.islandZoom)),
    "aria-label": "Zoom da Ilha e do Painel",
  }) as HTMLInputElement;
  const zoomValue = h("span", {
    class: "zoom-value",
    text: `${zoomPercent(settingsState.settings.islandZoom)}%`,
  });
  const syncZoomDisplay = (pct: number) => {
    const clampedPct = Math.max(100, Math.min(200, Math.round(pct)));
    zoomSlider.value = String(clampedPct);
    zoomSlider.style.setProperty("--zoom-pct", `${clampedPct - 100}%`);
    zoomValue.textContent = `${clampedPct}%`;
  };
  syncZoomDisplay(zoomPercent(settingsState.settings.islandZoom));
  let zoomSaveTimer: ReturnType<typeof setTimeout> | null = null;
  const clearZoomSaveTimer = () => {
    if (zoomSaveTimer !== null) {
      clearTimeout(zoomSaveTimer);
      zoomSaveTimer = null;
    }
  };
  const flushZoomSave = () => {
    clearZoomSaveTimer();
    void save();
  };
  const scheduleZoomSave = () => {
    clearZoomSaveTimer();
    zoomSaveTimer = setTimeout(() => {
      zoomSaveTimer = null;
      void save();
    }, 100);
  };
  zoomSlider.addEventListener("input", () => {
    const pct = Number(zoomSlider.value) || 100;
    syncZoomDisplay(pct);
    settingsState.settings.islandZoom = clampIslandZoom(pct / 100);
    scheduleZoomSave();
  });
  zoomSlider.addEventListener("change", () => {
    const pct = Number(zoomSlider.value) || 100;
    syncZoomDisplay(pct);
    settingsState.settings.islandZoom = clampIslandZoom(pct / 100);
    flushZoomSave();
  });
  const zoomReset = h("button", {
    type: "button",
    class: "zoom-reset",
    text: "Redefinir",
    onclick: () => {
      settingsState.settings.islandZoom = ISLAND_ZOOM_MIN;
      syncZoomDisplay(100);
      flushZoomSave();
    },
  });
  const zoomHint = h("div", {
    class: "hint",
    text: "Amplia a Ilha e o Painel até 200%. Atalhos: Ctrl +, Ctrl - e Ctrl 0.",
  });

  const autoClose = h("input", {
    type: "number",
    class: "field-w-72",
    min: "5",
    max: "120",
    step: "1",
    value: String(Math.round(settingsState.settings.autoCloseInterval)),
  }) as HTMLInputElement;
  autoClose.addEventListener("change", () => {
    settingsState.settings.autoCloseInterval = Math.max(
      5,
      Math.min(120, Number(autoClose.value) || 15),
    );
    autoClose.value = String(settingsState.settings.autoCloseInterval);
    void save();
  });

  // The closed island (core/closed.ts): what stays at the top of the screen.
  const closed = h("select", {}) as HTMLSelectElement;
  closed.append(
    h("option", {
      value: "mochi",
      text: t("Mochi, as on a Mac without a notch"),
    }),
    h("option", { value: "time", text: t("The time") }),
    h("option", { value: "datetime", text: t("The date and the time") }),
    h("option", { value: "claude", text: t("Claude usage") }),
    h("option", { value: "music", text: t("What's playing") }),
    h("option", { value: "empty", text: t("Nothing, just the island") }),
    h("option", { value: "hidden", text: t("Hide the island") }),
  );
  closed.value = closedIsland(settingsState.settings.closedIsland);
  closed.addEventListener("change", () => {
    settingsState.settings.closedIsland = closed.value;
    void save();
  });

  const corner = h("select", {}) as HTMLSelectElement;
  corner.append(
    h("option", { value: "top", text: t(N_("Notch (top centre)")) }),
  );
  // Fixed edge positions: plain pt-BR labels, not run through t()/N_.
  const edgeCorners: readonly (readonly [string, string])[] = [
    ["bottom@0.5", "Embaixo (centro)"],
    ["left@0.5", "Esquerda (meio)"],
    ["right@0.5", "Direita (meio)"],
  ];
  for (const [value, text] of edgeCorners)
    corner.append(h("option", { value, text }));
  for (const [value, label] of [
    ["topLeft", N_("Top left")],
    ["topRight", N_("Top right")],
    ["bottomLeft", N_("Bottom left")],
    ["bottomRight", N_("Bottom right")],
  ])
    corner.append(h("option", { value, text: t(label) }));
  // Dragged to a spot of its own ("top@0.3"): shown as such, until a fixed place is picked.
  const isEdgeCorner = edgeCorners.some(
    ([value]) => value === settingsState.settings.islandCorner,
  );
  if (settingsState.settings.islandCorner.includes("@") && !isEdgeCorner) {
    corner.append(
      h("option", {
        value: settingsState.settings.islandCorner,
        text: "Onde você arrastou",
      }),
    );
  }
  corner.value = settingsState.settings.islandCorner;
  if (!corner.value) corner.value = "top";
  corner.addEventListener("change", () => {
    settingsState.settings.islandCorner = corner.value;
    void save();
  });

  const screen = h("select", {}) as HTMLSelectElement;
  screen.append(
    h("option", { value: "primary", text: t("Main display") }),
    h("option", { value: "cursor", text: t("Display under the cursor") }),
  );
  screen.value = settingsState.settings.screen;
  void Bridge.listMonitors().then((list) => {
    for (const m of list ?? [])
      screen.append(h("option", { value: m.key, text: m.label }));
    // Set again now the option exists. A display saved under an older key (moved,
    // resized, or saved before names were kept) is shown by its place or its
    // name; one that is gone shows as the main one.
    const saved = settingsState.settings.screen;
    const [place, name] = saved.split("|");
    const keys = (list ?? []).map((m) => m.key);
    screen.value =
      keys.find((k) => k === saved) ??
      (saved.startsWith("at:")
        ? keys.find((k) => k.split("|")[0] === place)
        : undefined) ??
      (name ? keys.find((k) => k.split("|")[1] === name) : undefined) ??
      saved;
    if (!screen.value) screen.value = "primary";
  });
  screen.addEventListener("change", () => {
    settingsState.settings.screen = screen.value;
    void save();
  });

  const sound = toggle(settingsState.settings.soundEnabled, (v) => {
    settingsState.settings.soundEnabled = v;
    void save();
  });
  const openOnHover = toggle(settingsState.settings.openOnHover, (v) => {
    settingsState.settings.openOnHover = v;
    void save();
  });
  const pcVitals =
    HOST_OS === "windows"
      ? toggle(settingsState.settings.mochiReactsToPc, (v) => {
          settingsState.settings.mochiReactsToPc = v;
          void save();
        })
      : null;
  const autostart = toggle(settingsState.settings.autostart, (v) => {
    settingsState.settings.autostart = v;
    void save();
  });
  settingsState.generalSync = () => {
    setSwitch(sound, settingsState.settings.soundEnabled);
    setSwitch(openOnHover, settingsState.settings.openOnHover);
    if (pcVitals) setSwitch(pcVitals, settingsState.settings.mochiReactsToPc);
    setSwitch(autostart, settingsState.settings.autostart);
    // A field being edited keeps what is in it; it catches up when it is left.
    if (document.activeElement !== volume)
      volume.value = String(settingsState.settings.soundVolume);
    if (document.activeElement !== zoomSlider)
      syncZoomDisplay(zoomPercent(settingsState.settings.islandZoom));
    if (document.activeElement !== autoClose) {
      autoClose.value = String(
        Math.round(settingsState.settings.autoCloseInterval),
      );
    }
  };
  volume.addEventListener("blur", () => settingsState.generalSync?.());
  zoomSlider.addEventListener("blur", () => settingsState.generalSync?.());
  autoClose.addEventListener("blur", () => settingsState.generalSync?.());

  const openOnHoverHint = h("div", {
    class: "hint",
    text: t(
      "Hovering the island opens it; it folds again shortly after the pointer leaves. Click inside to keep it open.",
    ),
  });
  const pcVitalsHint = h("div", {
    class: "hint",
    text: t(
      "Mochi reacts to your CPU, memory, temperature and battery while he is visible.",
    ),
  });
  const alertsHint = h("div", {
    class: "hint",
    text: t(
      "When a pill other than the one shown finishes or hits an error, the notch shows it for a moment, then the pill you had comes back.",
    ),
  });
  const clickOpensHint = h("div", {
    class: "hint",
    text: t(
      "A click on a session's pill brings its terminal or editor forward, as Open terminal does.",
    ),
  });
  const showClockHint = h("div", {
    class: "hint",
    text: t(
      "The date and the time in the middle of the island when it is compact.",
    ),
  });
  const cornerHint = h("div", {
    class: "hint",
    text: "Ou segure a ilha (fora da Bússola e dos botões) e arraste: ao soltar, ela gruda na borda mais próxima.",
  });
  const closedHint = h("div", {
    class: "hint",
    text: t(
      "A PC has no notch: once closed, a small island stays at the top of the screen. Hover it to bring Coucou back. Hidden, move the pointer to the very top of the screen.",
    ),
  });
  const autoCloseHint = h("span", {
    class: "hint",
    text: t("seconds after you leave the island"),
  });

  const onboardingHint = h("div", {
    class: "hint",
    text: "Reabra o guia inicial de ditado local ou redefina o progresso das etapas.",
  });
  const openOnboardingBtn = h("button", {
    type: "button",
    text: "Abrir guia de início",
    onclick: () => {
      settingsState.navigateHub?.("onboarding");
    },
  });
  const resetOnboardingBtn = h("button", {
    type: "button",
    text: "Redefinir guia",
    onclick: () => {
      resetOnboardingState();
      announce("Guia de primeiros passos redefinido.", {
        politeness: "polite",
      });
      onboardingHint.textContent =
        "Progresso redefinido. Abra o guia para começar novamente pela etapa 1.";
    },
  });

  const anchorGroup = (id: string, ...children: HTMLElement[]) =>
    anchor(id, h("div", { class: "settings-anchor-group" }, ...children));

  return h(
    "section",
    {},
    h("h2", {}, h("span", { text: t("General") })),
    anchorGroup(
      "general.sound",
      labeledRow(t("Sound"), sound, { extra: [volume] }),
      h("div", { class: "row" }, soundsFolder, reloadSounds, customCount),
      h("div", {
        class: "hint",
        text: t(
          "Drop a file named like one of Mochi's sounds (finish.wav, approval.mp3, greet.m4a…) in the sounds folder to replace it, then Reload.",
        ),
      }),
    ),
    labeledRow("Zoom da Ilha e do Painel", zoomSlider, {
      describedBy: zoomHint,
      extra: [zoomValue, zoomReset],
    }),
    zoomHint,
    anchorGroup(
      "general.behavior",
      labeledRow(t("Open on hover"), openOnHover, {
        describedBy: openOnHoverHint,
      }),
      openOnHoverHint,
      ...(pcVitals
        ? [
            anchorGroup(
              "general.vitals",
              labeledRow(t("Mochi reacts to your PC"), pcVitals, {
                describedBy: pcVitalsHint,
              }),
              pcVitalsHint,
            ),
          ]
        : []),
      labeledRow(
        t("Open for every pill’s alerts"),
        toggle(settingsState.settings.alertsFromAllPills, (v) => {
          settingsState.settings.alertsFromAllPills = v;
          void save();
        }),
        { describedBy: alertsHint },
      ),
      alertsHint,
      labeledRow(
        t("Clicking an agent opens its window"),
        toggle(settingsState.settings.clickOpensWindow, (v) => {
          settingsState.settings.clickOpensWindow = v;
          void save();
        }),
        { describedBy: clickOpensHint },
      ),
      clickOpensHint,
      labeledRow(
        t("Show clock in the island"),
        toggle(settingsState.settings.showClock, (v) => {
          settingsState.settings.showClock = v;
          void save();
        }),
        { describedBy: showClockHint },
      ),
      showClockHint,
      labeledRow(t("Position"), corner, { describedBy: cornerHint }),
      cornerHint,
      labeledRow(t("Closed island shows"), closed, { describedBy: closedHint }),
      closedHint,
      labeledRow(t("Auto-close"), autoClose, {
        describedBy: autoCloseHint,
        extra: [autoCloseHint],
      }),
    ),
    anchorGroup("general.display", labeledRow(t("Island lives on"), screen)),
    anchorGroup(
      "general.startup",
      labeledRow(t("Launch at startup"), autostart),
    ),
    ...(LUMEN_WINDOWS
      ? [h("div", { class: "settings-group-block" }, ...falasRows())]
      : []),
    ...(LUMEN_WINDOWS
      ? [h("div", { class: "settings-group-block" }, ...appProfilesRows())]
      : []),
    h(
      "div",
      { class: "settings-group-block" },
      anchorGroup("general.recap", ...recapRows()),
      ...mochiAuditRows(),
      ...mochiPermissionsRows(),
    ),
    h(
      "div",
      { class: "settings-group-block" },
      anchorGroup("general.update", ...extraUpdateRows),
      ...extraBackupRows,
      labeledRow("Primeiros passos", openOnboardingBtn, {
        describedBy: onboardingHint,
        extra: [resetOnboardingBtn],
      }),
      onboardingHint,
    ),
    ...(LUMEN_WINDOWS ? [] : [anchorGroup("general.language", languageRow())]),
  );
}

/**
 * Settings → General → Language, as on the Mac: "System" follows the
 * system's language when Coucou has it (else English), or one of the ten.
 * Both windows and the tray switch in place, without a restart.
 */
function languageRow(): HTMLElement {
  const select = h("select", {}) as HTMLSelectElement;
  select.append(h("option", { value: "", text: t("System") }));
  for (const { code, name } of LANGUAGES)
    select.append(h("option", { value: code, text: name, lang: code }));
  select.value = LANGUAGES.some(
    (l) => l.code === settingsState.settings.language,
  )
    ? settingsState.settings.language
    : "";
  select.addEventListener("change", () => {
    settingsState.settings.language = select.value;
    void save();
    applyLanguage();
  });
  return labeledRow(t("Language"), select);
}

/** Settings → General → Weekly recap. The prefs live with the history in Rust. */
/** `jogo.exe` → "Jogo". */
function appLabel(exe: string): string {
  const stem = exe.replace(/\.exe$/i, "");
  return stem ? stem.charAt(0).toUpperCase() + stem.slice(1) : exe;
}

/**
 * Configurações → Geral → Perfis por app (src-tauri/src/app_profiles.rs): o que a ilha faz enquanto um programa
 * está na frente. A pessoa escolhe o app numa lista de programas abertos e recentes, sem digitar nada.
 */
function appProfilesRows(): HTMLElement[] {
  const MODES: [string, string][] = [
    ["alerts", "Só avisos importantes"],
    ["hide", "Esconder a ilha"],
  ];
  const list = h("div", { class: "stack-6" });
  const picker = h("div", { class: "row-gap-6" });
  const feedback = liveBannerSlot({ tag: "span", class: "hint" });
  const pickerScope = createInlineEditorScope();

  const draw = () => {
    redrawPreservingFocus(
      list,
      () => {
        const entries = Object.entries(
          settingsState.settings.appProfiles ?? {},
        );
        if (entries.length === 0) {
          list.append(
            h("div", { class: "hint", text: "Nenhum app com perfil ainda." }),
          );
        }
        for (const [exe, mode] of entries) {
          const select = h("select", {
            "data-focus-key": `app-profile-mode-${exe}`,
          }) as HTMLSelectElement;
          for (const [value, label] of MODES)
            select.append(h("option", { value, text: label }));
          select.value = mode === "hide" ? "hide" : "alerts";
          select.addEventListener("change", () => {
            settingsState.settings.appProfiles = {
              ...settingsState.settings.appProfiles,
              [exe]: select.value,
            };
            void save();
          });
          const remove = h("button", {
            text: "Tirar",
            "data-focus-key": `app-profile-remove-${exe}`,
            onclick: () => {
              const next = { ...settingsState.settings.appProfiles };
              delete next[exe];
              settingsState.settings.appProfiles = next;
              void save();
              draw();
            },
          });
          list.append(
            labeledRow(appLabel(exe), select, {
              labelClass: "label-wide",
              extra: [remove],
            }),
          );
        }
      },
      { fallback: () => add },
    );
  };

  const add = h("button", {
    text: "Escolher um app",
    onclick: async () => {
      pickerScope.close(false);
      clear(picker);
      feedback.clear();
      const apps = ((await Bridge.appProfilesCandidates()) ?? []).filter(
        (a) => !(a.exe in (settingsState.settings.appProfiles ?? {})),
      );
      if (apps.length === 0) {
        feedback.show(
          "Nenhum outro app aberto. Abra o programa e clique de novo.",
          { class: "hint", politeness: "polite", force: true },
        );
        return;
      }
      let firstBtn: HTMLButtonElement | null = null;
      for (const app of apps) {
        const candidateBtn = h("button", {
          text: app.name,
          title: app.exe,
          onclick: () => {
            settingsState.settings.appProfiles = {
              ...settingsState.settings.appProfiles,
              [app.exe]: "alerts",
            };
            void save();
            pickerScope.close(false);
            clear(picker);
            draw();
            const modeSelect = list.querySelector(
              `[data-focus-key="app-profile-mode-${app.exe}"]`,
            ) as HTMLElement | null;
            modeSelect?.focus?.();
          },
        }) as HTMLButtonElement;
        if (!firstBtn) firstBtn = candidateBtn;
        picker.append(candidateBtn);
      }
      pickerScope.open({
        container: picker,
        trigger: add,
        initialFocus: firstBtn,
        onClose: () => {
          clear(picker);
        },
      });
    },
  });

  draw();
  const clickThroughHint = h("div", {
    class: "hint",
    text: "Com Ctrl e Alt (os da esquerda) apertados, o clique passa pela ilha para o que está atrás dela. Soltou, volta ao normal.",
  });
  return [
    h("div", { class: "row" }, rowLabel("Perfis por app"), add, feedback.el),
    picker,
    list,
    h("div", {
      class: "hint",
      text: "Para cada app, a ilha esconde ou só mostra avisos importantes (pedidos de permissão) enquanto ele está na frente. Um pedido de permissão sempre aparece.",
    }),
    labeledRow(
      "Segurar Ctrl+Alt para clicar através da ilha",
      toggle(settingsState.settings.clickThroughHold ?? false, (v) => {
        settingsState.settings.clickThroughHold = v;
        void save();
      }),
      { describedBy: clickThroughHint },
    ),
    clickThroughHint,
  ];
}

/** Falas do Lumen (spec 2026-12-12-lumen-proativo): o bom dia na ilha e se as falas dizem nomes. */
function falasRows(): HTMLElement[] {
  const hora = h("select", {
    "aria-label": "Horário do bom dia",
  }) as HTMLSelectElement;
  for (let hh = 5; hh <= 11; hh++) {
    hora.append(
      h("option", {
        value: String(hh),
        text: `${String(hh).padStart(2, "0")}:00`,
      }),
    );
  }
  hora.value = String(horaDoBomDia(settingsState.settings.falaBomDiaHora));
  hora.disabled = !(settingsState.settings.falaBomDia ?? true);
  hora.addEventListener("change", () => {
    settingsState.settings.falaBomDiaHora = horaDoBomDia(Number(hora.value));
    void save();
  });
  const bomDiaHint = h("div", {
    class: "hint",
    text: "Uma vez por dia, na primeira vez que você volta ao computador depois do horário (até o meio-dia), o Lumen abre a ilha com o próximo compromisso, as tarefas de hoje e quem espera resposta. Não usa IA.",
  });
  const nomesHint = h("div", {
    class: "hint",
    text: "Desligado, a fala diz só quantas conversas esperam (bom para quando a tela está compartilhada).",
  });
  const vozHint = h("div", {
    class: "hint",
    text: "Com a voz escolhida em Voz e ditado → OK Lumen. Só das 7h às 22h, e nunca com o microfone em uso ou o Anotador gravando.",
  });
  const cutucadasHint = h("div", {
    class: "hint",
    text: "Compromisso em 10 minutos e conversa esperando resposta abrem a ilha com um botão para agir, até 3 vezes por dia. Depois disso, ou desligado, volta o aviso curto de sempre.",
  });
  const cutucadasSwitch = toggle(
    settingsState.settings.falaCutucadas ?? true,
    (v) => {
      settingsState.settings.falaCutucadas = v;
      void save();
    },
  );
  return [
    labeledRow(
      "Bom dia na ilha",
      toggle(settingsState.settings.falaBomDia ?? true, (v) => {
        settingsState.settings.falaBomDia = v;
        hora.disabled = !v;
        void save();
      }),
      {
        describedBy: bomDiaHint,
        extra: [h("span", { class: "hint", text: "a partir de" }), hora],
      },
    ),
    bomDiaHint,
    labeledRow(
      "Mostrar nomes nas falas",
      toggle(settingsState.settings.falaNomes ?? false, (v) => {
        settingsState.settings.falaNomes = v;
        void save();
      }),
      { describedBy: nomesHint },
    ),
    nomesHint,
    labeledRow(
      "Ler as falas em voz alta",
      toggle(settingsState.settings.falaVoz ?? false, (v) => {
        settingsState.settings.falaVoz = v;
        void save();
      }),
      { describedBy: vozHint },
    ),
    vozHint,
    labeledRow("Cutucadas", cutucadasSwitch, { describedBy: cutucadasHint }),
    cutucadasHint,
    ...(() => {
      const caladas = caladasRow(() => cutucadasSwitch);
      return [
        ...caladas.els,
        ...fecharDiaRows(),
        ...instrucoesRows(caladas.draw),
      ];
    })(),
  ];
}

/**
 * Checagens com instrução (L-LB3): "todo dia útil às 8h, me avise só se houver algo do banco". Cada uma com o
 * texto, a hora, só dias úteis, ligada e Apagar. Salvar aqui é a aprovação do dono: o modelo nunca cria nem muda.
 */
function instrucoesRows(onCaladasChange?: () => void): HTMLElement[] {
  const list = h("div", { class: "fala-instrucoes" });
  const add = h("button", { text: "Adicionar checagem" }) as HTMLButtonElement;
  const lista = () => [...(settingsState.settings.falaInstrucoes ?? [])];
  const guardar = (next: typeof settingsState.settings.falaInstrucoes) => {
    settingsState.settings.falaInstrucoes = next;
    void save();
  };
  const draw = () => {
    redrawPreservingFocus(
      list,
      () => {
        const atuais = lista();
        add.disabled = atuais.length >= MAX_INSTRUCOES;
        for (const item of atuais) {
          const texto = h("input", {
            type: "text",
            class: "field-grow",
            maxlength: String(MAX_TEXTO_INSTRUCAO),
            placeholder:
              "Ex.: me avise só se houver algo de cliente ou do banco",
            "aria-label": "Instrução da checagem",
            "data-focus-key": `instrucao-texto-${item.id}`,
          }) as HTMLInputElement;
          texto.value = item.texto;
          texto.addEventListener("change", () => {
            guardar(
              lista().map((i) =>
                i.id === item.id
                  ? {
                      ...i,
                      texto: texto.value.trim().slice(0, MAX_TEXTO_INSTRUCAO),
                    }
                  : i,
              ),
            );
            onCaladasChange?.();
          });
          const hora = h("input", {
            type: "time",
            "aria-label": "Horário da checagem",
            "data-focus-key": `instrucao-hora-${item.id}`,
          }) as HTMLInputElement;
          hora.value = `${String(item.hora).padStart(2, "0")}:${String(item.minuto).padStart(2, "0")}`;
          hora.addEventListener("change", () => {
            const [hh, mm] = hora.value.split(":").map(Number);
            if (!Number.isInteger(hh) || !Number.isInteger(mm)) return;
            guardar(
              lista().map((i) =>
                i.id === item.id ? { ...i, hora: hh, minuto: mm } : i,
              ),
            );
          });
          const uteis = h("input", {
            type: "checkbox",
            title: "Só de segunda a sexta",
            "data-focus-key": `instrucao-uteis-${item.id}`,
          }) as HTMLInputElement;
          uteis.checked = item.diasUteis;
          uteis.addEventListener("change", () =>
            guardar(
              lista().map((i) =>
                i.id === item.id ? { ...i, diasUteis: uteis.checked } : i,
              ),
            ),
          );
          const ligadaSwitch = toggle(
            item.ligada,
            (v) =>
              guardar(
                lista().map((i) =>
                  i.id === item.id ? { ...i, ligada: v } : i,
                ),
              ),
            "Ativar checagem",
          );
          ligadaSwitch.setAttribute(
            "data-focus-key",
            `instrucao-ligada-${item.id}`,
          );
          list.append(
            h(
              "div",
              { class: "row" },
              texto,
              hora,
              h("label", { class: "hint" }, uteis, " dias úteis"),
              ligadaSwitch,
              h("button", {
                text: "Apagar",
                "data-focus-key": `instrucao-apagar-${item.id}`,
                onclick: () => {
                  const key = chaveCaladaInstrucao(item.id);
                  if (
                    settingsState.settings.falaCaladas &&
                    key in settingsState.settings.falaCaladas
                  ) {
                    const nextCaladas = {
                      ...settingsState.settings.falaCaladas,
                    };
                    delete nextCaladas[key];
                    settingsState.settings.falaCaladas = nextCaladas;
                  }
                  guardar(lista().filter((i) => i.id !== item.id));
                  draw();
                  onCaladasChange?.();
                },
              }),
            ),
          );
        }
      },
      { fallback: () => add },
    );
  };
  add.addEventListener("click", () => {
    if (lista().length >= MAX_INSTRUCOES) return;
    const id = `i${Date.now().toString(36)}`;
    guardar([
      ...lista(),
      { id, texto: "", hora: 8, minuto: 0, diasUteis: true, ligada: true },
    ]);
    draw();
  });
  draw();
  return [
    h("div", { class: "row" }, rowLabel("Checagens com IA"), add),
    list,
    h("div", {
      class: "hint",
      text: "No horário (até 1 hora depois), o Lumen manda a sua instrução e o retrato do dia (agenda, tarefas, quem espera e e-mails não lidos) ao Claude ou ao ChatGPT, e só abre a ilha se houver algo. No máximo 6 chamadas por dia, e nenhuma com as duas assinaturas abaixo de 10 %.",
    }),
  ];
}

/** Fechar o dia (fala 3): ligar e a hora, de 15:00 a 21:00. */
function fecharDiaRows(): HTMLElement[] {
  const hora = h("select", {
    "aria-label": "Horário de fechar o dia",
  }) as HTMLSelectElement;
  for (let hh = 15; hh <= 21; hh++)
    hora.append(h("option", { value: String(hh), text: `${hh}:00` }));
  hora.value = String(
    horaDoFecharDia(settingsState.settings.falaFecharDiaHora),
  );
  hora.disabled = !(settingsState.settings.falaFecharDia ?? true);
  hora.addEventListener("change", () => {
    settingsState.settings.falaFecharDiaHora = horaDoFecharDia(
      Number(hora.value),
    );
    void save();
  });
  const fecharHint = h("div", {
    class: "hint",
    text: "Em dia útil, se ficou tarefa de hoje ou atrasada, o Lumen pergunta se você quer adiar tudo para amanhã (com Desfazer). Tarefas que se repetem ficam como estão.",
  });
  return [
    labeledRow(
      "Fechar o dia",
      toggle(settingsState.settings.falaFecharDia ?? true, (v) => {
        settingsState.settings.falaFecharDia = v;
        hora.disabled = !v;
        void save();
      }),
      {
        describedBy: fecharHint,
        extra: [h("span", { class: "hint", text: "a partir de" }), hora],
      },
    ),
    fecharHint,
  ];
}

type ProativoRegra = {
  id: string;
  kind: "mute" | "backoff" | "autoPause" | "snooze";
  alertType?: string;
  untilMs?: number;
  description: string;
};

type ProativoOutcomeCounts = {
  mostrou: number;
  clicou: number;
  executou?: number;
  abriu?: number;
  repreparou?: number;
  falhou?: number;
  dispensou: number;
  adiou: number;
  pulou: number;
  calou: number;
};

type ProativoOutcomeSummary7d = {
  fromDay: string;
  toDay: string;
  totals: ProativoOutcomeCounts;
  byType: Record<string, ProativoOutcomeCounts>;
};

const PROATIVO_ALERT_LABELS: Record<string, string> = {
  bomDia: "Bom dia",
  fecharDia: "Fechar o dia",
  instrucao: "Checagens com IA",
  compromisso: "Compromisso daqui a pouco",
  conversa: "Conversa esperando (ilha)",
  waiting: "Conversa esperando (avisos)",
  promise: "Promessas do dia",
  suggestion: "Sugestões",
  quota: "Aviso de cota baixa",
  followUp: "Cobrança de conversa",
  vigia: "Vigias",
  resumo: "Resumo do dia",
  antes: "Aviso antes do compromisso",
  depois: "Pós-reunião",
  integracao: "Integrações",
  balancoSemanal: "Balanço da semana",
  rotina: "Rotinas",
};

function proativoAlertLabel(alertType: string): string {
  if (alertType === "mail") return t("E-mails");
  return PROATIVO_ALERT_LABELS[alertType] ?? alertType;
}

function formatDayShortPtBr(isoDay: string): string {
  const parts = isoDay.split("-");
  if (parts.length !== 3) return isoDay;
  return `${parts[2]}/${parts[1]}`;
}

function formatOutcomeCountsPtBr(counts: ProativoOutcomeCounts): string {
  const plural = (n: number, singular: string, pluralWord: string) =>
    `${n} ${n === 1 ? singular : pluralWord}`;
  const parts = [
    plural(counts.mostrou, "mostrado", "mostrados"),
    plural(counts.clicou, "clicado", "clicados"),
    plural(counts.adiou, "adiado", "adiados"),
    plural(counts.dispensou, "dispensado", "dispensados"),
    plural(counts.pulou, "pulado", "pulados"),
  ];
  const executou = counts.executou ?? 0;
  const abriu = counts.abriu ?? 0;
  const repreparou = counts.repreparou ?? 0;
  const falhou = counts.falhou ?? 0;
  if (executou > 0) parts.push(plural(executou, "executado", "executados"));
  if (abriu > 0) parts.push(plural(abriu, "aberto", "abertos"));
  if (repreparou > 0) {
    parts.push(plural(repreparou, "repreparado", "repreparados"));
  }
  if (falhou > 0) parts.push(plural(falhou, "falha", "falhas"));
  return parts.join(" · ");
}

function totalOutcomeActivity(counts: ProativoOutcomeCounts): number {
  return (
    counts.mostrou +
    counts.clicou +
    (counts.executou ?? 0) +
    (counts.abriu ?? 0) +
    (counts.repreparou ?? 0) +
    (counts.falhou ?? 0) +
    counts.adiou +
    counts.dispensou +
    counts.pulou +
    counts.calou
  );
}

function downloadLocalTextFile(
  filename: string,
  content: string,
  mimeType: string,
): void {
  if (
    typeof Blob === "undefined" ||
    typeof URL === "undefined" ||
    typeof URL.createObjectURL !== "function"
  ) {
    return;
  }
  const blob = new Blob([content], { type: mimeType });
  const url = URL.createObjectURL(blob);
  const a = h("a", { href: url, download: filename }) as HTMLAnchorElement;
  a.style.display = "none";
  document.body?.append(a);
  if (typeof a.click === "function") a.click();
  if (typeof a.remove === "function") a.remove();
  if (typeof URL.revokeObjectURL === "function") {
    URL.revokeObjectURL(url);
  }
}

/**
 * Regras ativas (manuais e aprendidas) e resumo local dos últimos 7 dias por categoria
 * em Ajustes → Ilha, sincronizados sob demanda e via `proativo-changed`.
 */
function caladasRow(
  fallback?: HTMLElement | null | (() => HTMLElement | null),
): { els: HTMLElement[]; draw: () => void } {
  const box = h("div", { class: "row" });
  const summaryBox = h("div", {
    class: "proativo-summary",
    "data-proativo-summary": "7d",
  });
  const INSTRUCAO_PREFIX = "instrucao:";
  let regras: ProativoRegra[] = [];
  let summary: ProativoOutcomeSummary7d | null = null;
  let summaryLoaded = false;
  let exportStatus = "";
  const events = createSettingsEventScope({
    cleanups: settingsState.pageCleanups,
    isDisconnected: () =>
      box.isConnected === false && summaryBox.isConnected === false,
  });

  const clearLegacyMute = (alertType?: string) => {
    const current = settingsState.settings.falaCaladas;
    if (!alertType || !current) return;
    let changed = false;
    const next = { ...current };
    if (next[alertType] !== undefined) {
      delete next[alertType];
      changed = true;
    }
    if (alertType === "instrucao") {
      for (const k of Object.keys(next)) {
        if (k.startsWith(INSTRUCAO_PREFIX)) {
          delete next[k];
          changed = true;
        }
      }
    }
    if (!changed) return;
    settingsState.settings.falaCaladas = next;
    void save();
  };

  const refreshSummary = async () => {
    const nextSummary = await Bridge.proativoOutcomeSummary7d().catch(
      () => null,
    );
    if (events.isDisposed()) return;
    if (nextSummary) {
      summary = nextSummary;
      summaryLoaded = true;
      drawSummary();
    }
  };

  const refresh = async () => {
    const [nextRegras, nextSummary] = await Promise.all([
      Bridge.proativoRegras().catch(() => null),
      Bridge.proativoOutcomeSummary7d().catch(() => null),
    ]);
    if (events.isDisposed()) return;
    if (nextRegras) regras = nextRegras;
    if (nextSummary) {
      summary = nextSummary;
      summaryLoaded = true;
    }
    draw();
  };

  const findActiveRuleForCategory = (
    alertType: string,
  ): ProativoRegra | undefined =>
    regras.find((r) => r.alertType === alertType && r.kind === "mute") ??
    regras.find((r) => r.alertType === alertType);

  const drawRules = () => {
    redrawPreservingFocus(
      box,
      () => {
        const now = Date.now();
        const instrucoes = settingsState.settings.falaInstrucoes ?? [];
        const cobertos = new Set(
          regras
            .filter((r) => r.kind === "mute" && r.alertType)
            .map((r) => r.alertType as string),
        );
        const vivas: { kind: string; ate: number; label: string }[] = [];
        for (const [kind, ate] of Object.entries(
          settingsState.settings.falaCaladas ?? {},
        )) {
          if (typeof ate !== "number" || ate <= now || cobertos.has(kind))
            continue;
          if (kind.startsWith(INSTRUCAO_PREFIX)) {
            if (cobertos.has("instrucao")) continue;
            const id = kind.slice(INSTRUCAO_PREFIX.length);
            const inst = instrucoes.find((i) => i.id === id);
            if (!inst) continue;
            vivas.push({
              kind,
              ate,
              label: inst.texto.trim() || "Checagem com IA",
            });
          } else {
            vivas.push({
              kind,
              ate,
              label: proativoAlertLabel(kind),
            });
          }
        }
        const total = regras.length + vivas.length;
        box.style.display = total > 0 ? "" : "none";
        if (total === 0) return;
        box.append(rowLabel("O que o Lumen aprendeu"));
        for (const regra of regras) {
          const actionText = regra.kind === "autoPause" ? "Reativar" : "Apagar";
          const btn = h("button", {
            type: "button",
            text: actionText,
            "data-focus-key": `calada-regra-${regra.id}`,
          }) as HTMLButtonElement;
          setContextualLabel(btn, actionText, regra.description);
          btn.addEventListener("click", async () => {
            if (btn.getAttribute("aria-disabled") === "true") return;
            btn.setAttribute("aria-disabled", "true");
            try {
              const nextRegras = await Bridge.proativoApagarRegra(regra.id);
              if (events.isDisposed()) return;
              regras = nextRegras ?? regras.filter((r) => r.id !== regra.id);
              clearLegacyMute(regra.alertType);
              draw();
              void refreshSummary();
            } catch {
              btn.removeAttribute("aria-disabled");
            }
          });
          box.append(
            h("span", {
              class: "hint",
              text: regra.description,
            }),
            btn,
          );
        }
        for (const { kind, ate, label } of vivas) {
          const dia = new Date(ate).toLocaleDateString("pt-BR", {
            day: "2-digit",
            month: "2-digit",
          });
          const reactivateBtn = h("button", {
            type: "button",
            text: "Reativar",
            "data-focus-key": `calada-viva-${kind}`,
            onclick: () => {
              clearLegacyMute(kind);
              draw();
            },
          }) as HTMLButtonElement;
          setContextualLabel(reactivateBtn, "Reativar", label);
          box.append(
            h("span", {
              class: "hint",
              text: `${label} silenciado até ${dia}.`,
            }),
            reactivateBtn,
          );
        }
      },
      { fallback },
    );
  };

  const drawSummary = () => {
    redrawPreservingFocus(
      summaryBox,
      () => {
        if (!summaryLoaded || !summary) {
          summaryBox.style.display = "none";
          return;
        }
        summaryBox.style.display = "";
        const periodo =
          summary.fromDay && summary.toDay
            ? ` (${formatDayShortPtBr(summary.fromDay)} a ${formatDayShortPtBr(summary.toDay)})`
            : "";
        const exportJsonBtn = h("button", {
          type: "button",
          text: "Exportar JSON",
          "data-focus-key": "proativo-summary-export-json",
        }) as HTMLButtonElement;
        const exportCsvBtn = h("button", {
          type: "button",
          text: "Exportar CSV",
          "data-focus-key": "proativo-summary-export-csv",
        }) as HTMLButtonElement;
        const runExport = async (
          format: "json" | "csv",
          btn: HTMLButtonElement,
        ) => {
          if (btn.getAttribute("aria-disabled") === "true") return;
          btn.setAttribute("aria-disabled", "true");
          try {
            const exported =
              await Bridge.proativoExportOutcomeSummary7d(format);
            if (events.isDisposed()) return;
            if (exported) {
              downloadLocalTextFile(
                exported.filename,
                exported.content,
                format === "json"
                  ? "application/json;charset=utf-8"
                  : "text/csv;charset=utf-8",
              );
              exportStatus = `Resumo de 7 dias exportado em ${format.toUpperCase()} (somente números, sem dados pessoais).`;
            } else {
              exportStatus = "Não foi possível exportar o resumo agora.";
            }
            drawSummary();
          } catch {
            if (events.isDisposed()) return;
            exportStatus = "Não foi possível exportar o resumo agora.";
            drawSummary();
          }
        };
        exportJsonBtn.addEventListener("click", () => {
          void runExport("json", exportJsonBtn);
        });
        exportCsvBtn.addEventListener("click", () => {
          void runExport("csv", exportCsvBtn);
        });
        summaryBox.append(
          h(
            "div",
            { class: "row" },
            rowLabel("Resumo dos últimos 7 dias"),
            h("span", {
              class: "hint proativo-summary-totals",
              text: `Total${periodo}: ${formatOutcomeCountsPtBr(summary.totals)}`,
            }),
          ),
          h(
            "div",
            { class: "row proativo-summary-export" },
            exportJsonBtn,
            exportCsvBtn,
            ...(exportStatus
              ? [
                  statusBanner({
                    class: "hint proativo-summary-export-status",
                    text: exportStatus,
                  }),
                ]
              : []),
          ),
        );

        const categories = Object.entries(summary.byType).sort(
          ([a, ca], [b, cb]) => {
            const diff = totalOutcomeActivity(cb) - totalOutcomeActivity(ca);
            if (diff !== 0) return diff;
            const la = proativoAlertLabel(a);
            const lb = proativoAlertLabel(b);
            return la.localeCompare(lb, "pt-BR");
          },
        );

        if (categories.length === 0) {
          summaryBox.append(
            h("div", {
              class: "hint",
              text: "Nenhum aviso proativo registrado nos últimos 7 dias.",
            }),
          );
          return;
        }

        const list = h("div", { class: "proativo-summary-list" });
        for (const [alertType, counts] of categories) {
          const label = proativoAlertLabel(alertType);
          const activeRule = findActiveRuleForCategory(alertType);
          const actionBtn = activeRule
            ? (h("button", {
                type: "button",
                text: "Reativar",
                "data-focus-key": `proativo-summary-action-${alertType}`,
              }) as HTMLButtonElement)
            : (h("button", {
                type: "button",
                text: "Silenciar 7 dias",
                "data-focus-key": `proativo-summary-action-${alertType}`,
              }) as HTMLButtonElement);
          setContextualLabel(
            actionBtn,
            activeRule ? "Reativar" : "Silenciar 7 dias",
            label,
          );
          actionBtn.addEventListener("click", async () => {
            if (actionBtn.getAttribute("aria-disabled") === "true") return;
            actionBtn.setAttribute("aria-disabled", "true");
            try {
              if (activeRule) {
                const nextRegras = await Bridge.proativoApagarRegra(
                  activeRule.id,
                );
                if (events.isDisposed()) return;
                if (nextRegras) regras = nextRegras;
                clearLegacyMute(alertType);
              } else {
                await Bridge.proativoRegistrar(alertType, "calou");
                if (events.isDisposed()) return;
              }
              await refresh();
            } catch {
              actionBtn.removeAttribute("aria-disabled");
            }
          });

          list.append(
            h(
              "div",
              {
                class: "row proativo-summary-item",
                "data-alert-type": alertType,
              },
              h(
                "div",
                { class: "proativo-summary-meta" },
                h("span", { class: "proativo-summary-name", text: label }),
                h("span", {
                  class: "hint proativo-summary-counts",
                  text: formatOutcomeCountsPtBr(counts),
                }),
              ),
              actionBtn,
            ),
          );
        }
        summaryBox.append(list);
      },
      { fallback },
    );
  };

  const draw = () => {
    drawRules();
    drawSummary();
  };

  draw();
  void refresh();
  events.listen<unknown>("proativo-changed", () => {
    void refresh();
  });
  return { els: [box, summaryBox], draw };
}

function recapRows(): HTMLElement[] {
  const T = {
    label: t("Weekly recap"),
    keep: t("Keep a history of my coding sessions"),
    clear: t("Clear history"),
    cleared: t("History cleared."),
    about: t(
      "Counts and project names only — never commands, files or prompts. Kept on this computer for 12 weeks.",
    ),
  };
  const feedback = liveBannerSlot({ tag: "span", class: "hint" });
  const confirmHost = h("div", {});
  const sw = toggle(true, (v) => {
    void Bridge.recapSetEnabled(v);
  });
  void Bridge.recapPrefs().then((prefs) => {
    if (prefs) setSwitch(sw, prefs.enabled);
  });
  const clearBtn = h("button", {
    class: "danger",
    text: T.clear,
  }) as HTMLButtonElement;
  wireDestructiveAction(clearBtn, {
    host: confirmHost,
    message: t("Clear saved weekly recap history?"),
    confirmLabel: T.clear,
    onConfirm: async () => {
      try {
        await Bridge.recapClear();
        feedback.show(T.cleared, {
          class: "hint",
          politeness: "polite",
          force: true,
        });
        window.setTimeout(() => {
          feedback.clear();
        }, 2400);
      } catch (err) {
        showUserErrorInSlot(feedback, err, {
          fallback: "Não foi possível limpar o histórico do resumo semanal.",
          class: "notice err",
          force: true,
          context: "settings.general.recapClear",
        });
      }
    },
  });
  const keepHint = h("span", { class: "hint", text: T.keep });
  return [
    labeledRow(T.label, sw, { describedBy: keepHint, extra: [keepHint] }),
    h("div", { class: "row" }, rowLabelSpacer(), clearBtn, feedback.el),
    confirmHost,
    h(
      "div",
      { class: "row" },
      rowLabelSpacer(),
      h("span", {
        class: "hint field-fill",
        text: T.about,
      }),
    ),
  ];
}

/** Settings → General → Assistant tool log (local, redacted). */
export function mochiAuditRows(): HTMLElement[] {
  const T = {
    label: t("Tool log"),
    clear: t("Clear tool log"),
    cleared: t("Tool log cleared."),
    about: t(
      "Stored only on this computer and redacted — never raw arguments, secrets or personal paths.",
    ),
  };
  const countHint = h("span", { class: "hint" });
  const feedback = liveBannerSlot({ tag: "span", class: "hint" });
  let clearTimer: number | null = null;
  let clearedActive = false;

  const setCount = (entries: MochiAuditEntry[] | null | undefined) => {
    const count = Array.isArray(entries) ? entries.length : 0;
    countHint.textContent = tn(
      "{count} local entry",
      "{count} local entries",
      count,
    );
  };
  setCount([]);
  void MochiBridge.auditList()
    .then((entries) => {
      setCount(clearedActive ? [] : entries);
    })
    .catch(() => {});

  const clearBtn = h("button", {
    class: "danger",
    text: T.clear,
  }) as HTMLButtonElement;
  const auditConfirmHost = h("div", {});
  wireDestructiveAction(clearBtn, {
    host: auditConfirmHost,
    message: t("Clear the local tool log?"),
    confirmLabel: T.clear,
    keepDisabled: () => clearTimer !== null,
    onConfirm: async () => {
      if (clearTimer !== null) {
        window.clearTimeout(clearTimer);
        clearTimer = null;
      }
      try {
        await MochiBridge.auditClear();
        clearedActive = true;
        setCount([]);
        feedback.show(T.cleared, {
          class: "hint",
          politeness: "polite",
          force: true,
        });
        clearTimer = window.setTimeout(() => {
          clearTimer = null;
          clearedActive = false;
          clearBtn.disabled = false;
          feedback.clear();
        }, 2400);
      } catch (err) {
        showUserErrorInSlot(feedback, err, {
          fallback: "Não foi possível limpar o registro de ferramentas.",
          class: "notice err",
          force: true,
          context: "settings.general.clearToolLog",
        });
      }
    },
  });

  return [
    h("div", { class: "row" }, rowLabel(T.label), countHint),
    h("div", { class: "row" }, rowLabelSpacer(), clearBtn, feedback.el),
    auditConfirmHost,
    h(
      "div",
      { class: "row" },
      rowLabelSpacer(),
      h("span", {
        class: "hint field-fill",
        text: T.about,
      }),
    ),
  ];
}

/** Settings → General → Assistant permanent tool permissions & fail-closed recovery. */
export function mochiPermissionsRows(): HTMLElement[] {
  const T = {
    label: t("Tool permissions"),
    none: t("No permanent tool permissions."),
    invalidReason: t("Invalid or missing permissions file."),
    reset: t("Restore default permissions"),
    revoke: t("Revoke"),
  };
  const box = h("div", { class: "mochi-permissions", tabindex: "-1" });
  const errorBox = alertBanner({ class: "notice err", style: "display:none" });

  const showError = (err: unknown) => {
    const msg = userErrorText(
      err,
      "Não foi possível atualizar as permissões das ferramentas.",
      { context: "settings.general.toolPermissions" },
    );
    errorBox.textContent = msg;
    errorBox.style.display = "block";
    announce(msg, { politeness: "assertive" });
  };

  const render = (
    status: Awaited<ReturnType<typeof MochiBridge.permissionsStatus>>,
  ) => {
    redrawPreservingFocus(
      box,
      () => {
        errorBox.style.display = "none";

        if (!status || (status.healthy && status.alwaysAllow.length === 0)) {
          box.append(
            h(
              "div",
              { class: "row" },
              rowLabel(T.label),
              h("span", { class: "hint", text: T.none }),
            ),
          );
          return;
        }

        if (!status.healthy) {
          const reason = status.failClosedReason || T.invalidReason;
          const resetConfirmHost = h("div", {});
          const resetBtn = h("button", {
            class: "danger",
            text: T.reset,
            "data-focus-key": "mochi-permissions-reset",
          }) as HTMLButtonElement;
          wireDestructiveAction(resetBtn, {
            host: resetConfirmHost,
            message: t(
              "Restore default tool permissions? Permanent allowances will be cleared.",
            ),
            confirmLabel: T.reset,
            ariaDisabled: true,
            onConfirm: async () => {
              try {
                await MochiBridge.permissionsResetDefault();
                await refresh();
              } catch (err) {
                showError(err);
              }
            },
          });

          box.append(
            h(
              "div",
              { class: "row" },
              rowLabel(T.label),
              alertBanner({
                class: "notice err field-fill",
                text: t("Permissions locked (fail-closed): {reason}", {
                  reason,
                }),
              }),
            ),
            h("div", { class: "row" }, rowLabelSpacer(), resetBtn),
            resetConfirmHost,
            errorBox,
          );
          return;
        }

        const permList = h("div", { class: "perm-list" });
        status.alwaysAllow.forEach((toolId) => {
          const revokeBtn = h("button", {
            text: T.revoke,
            "data-focus-key": `mochi-permission-revoke-${toolId}`,
            onclick: async () => {
              if (revokeBtn.getAttribute("aria-disabled") === "true") return;
              revokeBtn.setAttribute("aria-disabled", "true");
              try {
                await MochiBridge.permissionsRevoke(toolId);
                await refresh();
              } catch (err) {
                revokeBtn.removeAttribute("aria-disabled");
                showError(err);
              }
            },
          }) as HTMLButtonElement;
          setContextualLabel(revokeBtn, T.revoke, toolId);

          permList.append(
            h(
              "div",
              { class: "perm-row" },
              h("code", { text: toolId }),
              revokeBtn,
            ),
          );
        });
        box.append(
          h("div", { class: "row" }, rowLabel(T.label)),
          permList,
          errorBox,
        );
      },
      { fallback: () => box },
    );
  };

  const refresh = async () => {
    const status = await MochiBridge.permissionsStatus().catch(() => null);
    render(status);
  };

  render(null);
  void refresh();

  return [box];
}

export function memoryAndPreferencesSection(): HTMLElement {
  let active = true;
  settingsState.pageCleanups.push(() => {
    active = false;
  });

  const memoria = memoriaSecao(() => active);
  const rulesContainer = h("div", { class: "av-list", tabindex: "-1" });
  const rulesNotice = sectionNoticeSlot();
  const ruleDeleteConfirm = createInlineConfirmScope();

  function drawRulesLoadError(errorText: string) {
    if (!active) return;
    redrawPreservingFocus(
      rulesContainer,
      () => {
        ruleDeleteConfirm.close(false);
        const retryBtn = button(
          t("Try again"),
          () => {
            if (retryBtn.getAttribute("aria-disabled") === "true") return;
            retryBtn.setAttribute("aria-disabled", "true");
            loadRules();
          },
          "",
          true,
        );
        retryBtn.setAttribute("data-focus-key", "learned-rules-retry");
        rulesContainer.append(
          sectionHeading(t("Learned rules"), "av-title"),
          rulesNotice.el,
          retryBtn,
        );
        rulesNotice.show(errorText, { force: true });
      },
      { fallback: () => rulesContainer },
    );
  }

  function drawRules(view: AvisosView | null) {
    if (!active) return;
    redrawPreservingFocus(
      rulesContainer,
      () => {
        ruleDeleteConfirm.close(false);
        const rules = view?.rules ?? [];
        rulesContainer.append(
          sectionHeading(t("Learned rules"), "av-title"),
          rulesNotice.el,
        );
        if (rules.length === 0) {
          const emptyCard = emptyState(
            t("No learned rules yet."),
            t(
              "When you mark a notice as useful or mute a topic, Lumen records your preference here.",
            ),
            [],
          );
          emptyCard.classList.add("hub-state-compact");
          rulesContainer.append(emptyCard);
          return;
        }
        const rulesBox = h("div", { class: "av-rules" });
        for (const r of rules) {
          const sentence = ruleSentence(r);
          const confirmSlot = h("div", { class: "hub-confirm-slot" });
          const deleteBtn = contextualButton(
            t("Delete"),
            sentence,
            () => {
              ruleDeleteConfirm.open({
                message: t("Delete learned rule “{name}”?", {
                  name: sentence,
                }),
                trigger: deleteBtn,
                host: confirmSlot,
                onConfirm: () => {
                  if (deleteBtn.getAttribute("aria-disabled") === "true")
                    return;
                  deleteBtn.setAttribute("aria-disabled", "true");
                  deleteBtn.focus();
                  void AvisosBridge.deleteRule(r.id)
                    .then((res) => {
                      if (!active) return;
                      if (res.ok) {
                        rulesNotice.clear();
                        drawRules(res.value);
                        return;
                      }
                      deleteBtn.removeAttribute("aria-disabled");
                      rulesNotice.show(
                        userErrorText(
                          res.error,
                          "Não foi possível apagar a regra aprendida.",
                          { context: "settings.general.learnedRulesDelete" },
                        ),
                        { force: true },
                      );
                    })
                    .catch((err) => {
                      if (!active) return;
                      deleteBtn.removeAttribute("aria-disabled");
                      rulesNotice.show(
                        userErrorText(
                          err,
                          "Não foi possível apagar a regra aprendida.",
                          { context: "settings.general.learnedRulesDelete" },
                        ),
                        { force: true },
                      );
                    });
                },
              });
            },
            "",
            true,
          );
          deleteBtn.setAttribute(
            "data-focus-key",
            `learned-rule-delete-${r.id}`,
          );
          rulesBox.append(
            h(
              "div",
              { class: "av-rule" },
              h("span", { class: "av-rule-text", text: sentence }),
              deleteBtn,
              confirmSlot,
            ),
          );
        }
        rulesContainer.append(rulesBox);
      },
      { fallback: () => rulesContainer },
    );
  }

  function loadRules() {
    void AvisosBridge.view()
      .then((res) => {
        if (!active) return;
        if (!res.ok) {
          drawRulesLoadError(
            userErrorText(
              res.error,
              "Não foi possível carregar as regras aprendidas.",
              { context: "settings.general.learnedRulesLoad" },
            ),
          );
          return;
        }
        rulesNotice.clear();
        drawRules(res.value);
      })
      .catch((err) => {
        if (!active) return;
        drawRulesLoadError(
          userErrorText(
            err,
            "Não foi possível carregar as regras aprendidas.",
            { context: "settings.general.learnedRulesLoad" },
          ),
        );
      });
  }

  void memoria.reload();
  loadRules();

  return anchor(
    "general.memoria",
    h(
      "section",
      { "data-kind": "memory-preferences" },
      h("h2", { text: t("Memory and preferences") }),
      memoria.el,
      rulesContainer,
    ),
  );
}

export async function buildGeneralPage(
  container: HTMLElement,
): Promise<(() => HTMLElement[]) | null> {
  const [updatesMod, backupMod] = await Promise.all([
    import("./updates"),
    LUMEN_WINDOWS ? import("./backup") : Promise.resolve(null),
  ]);
  if (settingsState.root !== container) return null;
  return () => [
    generalSection(
      updatesMod.updateRows(toggle, settingsState.version),
      backupMod ? backupMod.backupRows() : [],
    ),
    memoryAndPreferencesSection(),
  ];
}
