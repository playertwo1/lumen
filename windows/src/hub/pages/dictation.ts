// Dictation: today's dictations with search and copy, the big numbers, and the
// way to the Notetaker. Until dictation is set up, the steps to get there.
// Port of FlowHubHome.swift.

import { h, clear } from "../../views/dom";
import { t } from "../../i18n/i18n";
import { onEvent } from "../../core/bridge";
import {
  FlowBridge,
  type FlowEntry,
  type FlowStats,
  dictationModel,
  flowKeyId,
} from "../../core/flow";
import type { HubContext } from "../shell";
import { glowCard } from "../hero";
import {
  createDictationTestBox,
  createMicTestControl,
  focusDictationTestBox,
} from "../mic-sandbox";
import {
  button,
  card,
  emptyState,
  icon,
  iconButton,
  keyLabel,
  label,
  number,
  row,
  select,
  shortCount,
  toggle,
} from "../ui";
import { modelsControl } from "./flowsettings";
import { pageSave } from "../save";

function dayKey(ms: number): string {
  const d = new Date(ms);
  return `${d.getFullYear()}-${d.getMonth() + 1}-${d.getDate()}`;
}

function dayTitle(ms: number): string {
  const today = new Date();
  const yesterday = new Date(Date.now() - 86_400_000);
  if (dayKey(ms) === dayKey(today.getTime())) return t("Today");
  if (dayKey(ms) === dayKey(yesterday.getTime())) return t("Yesterday");
  return new Date(ms).toLocaleDateString(
    document.documentElement.lang || undefined,
    { weekday: "long", day: "numeric", month: "long" },
  );
}

function time(ms: number): string {
  return new Date(ms).toLocaleTimeString(
    document.documentElement.lang || undefined,
    { hour: "2-digit", minute: "2-digit" },
  );
}

export async function dictationPage(page: HTMLElement, ctx: HubContext) {
  const status = ctx.status;
  const key = keyLabel(
    status.keys === "wayland" ? "wayland" : flowKeyId(status.prefs),
    status.platform,
  );

  const record = button(
    t("Record a call"),
    () => {
      void FlowBridge.startNote().then(
        () => ctx.navigate("notes"),
        (err) => alertLine.replaceChildren(String(err)),
      );
    },
    "primary",
  );
  record.prepend(
    h("span", {
      class: "hub-rec",
      style: "background:#170c04;box-shadow:none;margin-inline-end:8px",
    }),
  );
  const alertLine = h("div", { class: "hub-note" });
  page.append(
    ctx.hero(
      "dictation",
      t("Dictation"),
      t("Hold {0} anywhere, speak, let go: it's pasted.", { 0: key }),
      [record],
    ),
  );
  page.append(alertLine);

  page.append(setup(ctx, key));

  const [history, stats] = await Promise.all([
    FlowBridge.history(),
    FlowBridge.stats(),
  ]);
  let entries: FlowEntry[] = history ?? [];
  let query = "";

  const list = h("div", {
    style: "display:flex;flex-direction:column;gap:10px",
  });
  const search = h("input", {
    class: "hub-input",
    placeholder: t("Search dictations"),
    type: "search",
  }) as HTMLInputElement;
  search.addEventListener("input", () => {
    query = search.value.trim().toLowerCase();
    draw();
  });

  function draw() {
    clear(list);
    if (status.prefs.keepDays === 0) {
      list.append(
        emptyState(
          "Histórico de ditados desligado",
          t("The history is off. Turn it on in Settings → Privacy."),
          [
            button(
              "Ajustes de voz",
              () => ctx.navigate("flowsettings"),
              "primary",
              true,
            ),
          ],
        ),
      );
      return;
    }
    const shown = query
      ? entries.filter((e) => e.text.toLowerCase().includes(query))
      : entries;
    if (shown.length === 0) {
      if (query) {
        list.append(
          emptyState("Nenhum ditado encontrado", t("No dictation matches."), [
            button(
              "Limpar busca",
              () => {
                search.value = "";
                query = "";
                draw();
              },
              "primary",
              true,
            ),
          ]),
        );
      } else {
        list.append(
          emptyState(
            "Nenhuma transcrição ainda",
            `Segure ${key} em qualquer app ou use a caixa de teste acima.`,
            [
              button(
                "Testar ditado agora",
                () => {
                  focusDictationTestBox(page);
                },
                "primary",
                true,
              ),
              button(
                "Ajustes de voz",
                () => ctx.navigate("flowsettings"),
                "",
                true,
              ),
            ],
          ),
        );
      }
      return;
    }
    let group: HTMLElement | null = null;
    let groupDay = "";
    for (const e of shown.slice(0, 300)) {
      const d = dayKey(e.date);
      if (!group || d !== groupDay) {
        groupDay = d;
        list.append(h("div", { class: "hub-day", text: dayTitle(e.date) }));
        group = h("div", { class: "hub-entries" });
        list.append(group);
      }
      const when = h(
        "div",
        { class: "when" },
        h("span", { text: time(e.date) }),
      );
      if (e.app)
        when.append(h("span", { class: "hub-tag", text: e.app, title: e.app }));
      const tools = h(
        "div",
        { class: "tools" },
        iconButton("copy", t("Copy"), () => void FlowBridge.copy(e.text)),
        iconButton("trash", t("Delete"), () => {
          void saveHistory(async () => {
            await FlowBridge.deleteEntry(e.id);
            entries = entries.filter((x) => x.id !== e.id);
            draw();
          });
        }),
      );
      group.append(
        h(
          "div",
          { class: "hub-entry" },
          when,
          h("div", { class: "words", text: e.text }),
          tools,
        ),
      );
    }
  }

  const left = h(
    "div",
    { style: "display:flex;flex-direction:column;gap:10px;min-width:0" },
    h("div", { class: "hub-history-head" }, label(t("History")), search),
  );
  left.dataset.anchor = "flow.history";
  const saveHistory = pageSave(left);
  left.append(list);
  const right = h(
    "div",
    { style: "display:flex;flex-direction:column;gap:14px" },
    numbers(stats),
    promo(ctx),
  );
  page.append(h("div", { class: "hub-columns" }, left, right));
  draw();

  const unlisten = await onEvent<FlowEntry | null>("flow-history", (entry) => {
    if (!entry) return;
    entries = [entry, ...entries.filter((x) => x.id !== entry.id)];
    draw();
    void FlowBridge.stats().then((s) =>
      right.firstElementChild?.replaceWith(numbers(s)),
    );
  });
  const prevLeave = ctx.onLeave;
  ctx.onLeave = () => {
    unlisten();
    prevLeave?.();
  };
}

function numbers(stats: FlowStats | null): HTMLElement {
  const all = stats?.all;
  const big = (value: string, text: string) =>
    h(
      "div",
      { class: "hub-big-number" },
      h("b", { text: value }),
      h("span", { text }),
    );
  const ok = h("div", { class: "hub-ok" });
  ok.append(icon("check"), h("span", { text: t("Unlimited and free") }));
  ok.querySelector("svg")?.setAttribute(
    "style",
    "width:15px;height:15px;fill:none;stroke:currentColor;stroke-width:2.2",
  );
  return card(
    big(shortCount(all?.words ?? 0), t("words dictated")),
    big(number(all?.wordsPerMinute ?? 0), t("words/min")),
    big(number(stats?.streak ?? 0), t("days in a row")),
    h("div", { class: "hub-divider" }),
    ok,
  );
}

function promo(ctx: HubContext): HTMLElement {
  return glowCard(
    "#FB923C",
    h("div", { style: "font:700 15px var(--font)", text: t("The Notetaker") }),
    h("div", {
      class: "hub-note",
      style: "color:#b7bbc2",
      text: t(
        "Your calls transcribed person by person, with a summary and the to-dos. No bot in the meeting.",
      ),
    }),
    h("button", {
      class: "hub-link",
      text: t("Open the Notetaker →"),
      onclick: () => ctx.navigate("notes"),
    }),
  );
}

/** Local dictation setup, live microphone meter, and inline dictation sandbox. */
function setup(ctx: HubContext, key: string): HTMLElement {
  const status = ctx.status;
  const mics: [string, string][] = [
    ["", t("System default")],
    ...status.mics.map((m): [string, string] => [m.name, m.name]),
  ];
  if (status.prefs.mic && !mics.some(([id]) => id === status.prefs.mic)) {
    mics.push([status.prefs.mic, status.prefs.mic]);
  }
  let selectedMic = status.prefs.mic;
  const micTest = createMicTestControl(ctx, () => selectedMic);
  const micSelect = select(
    mics,
    status.prefs.mic,
    (mic) => {
      selectedMic = mic;
      void ctx
        .setPrefs((p) => (p.mic = mic))
        .then(() => micTest.restartIfTesting(mic));
    },
    t("Microphone"),
  );

  // Arara needs the shared Whisper download even when it is not yet installed.
  const arara =
    status.platform === "windows" && status.prefs.speechModel === "arara_pt_br";
  const modelRow =
    arara || dictationModel(status) === status.models.whisper
      ? row(
          "Whisper Large v3 Turbo",
          null,
          modelsControl(ctx, () => ctx.navigate("dictation"), "whisper"),
        )
      : row(
          "Parakeet offline",
          null,
          modelsControl(ctx, () => ctx.navigate("dictation")),
        );

  const leftCol = h(
    "div",
    { class: "hub-setup-col" },
    h(
      "div",
      { class: "hub-setup-row" },
      row(
        "Ativar ditado",
        null,
        toggle(
          status.prefs.enabled,
          (on) => {
            void ctx
              .setPrefs((p) => (p.enabled = on))
              .then(() => ctx.navigate("dictation"));
          },
          "Ativar ditado",
        ),
      ),
    ),
    h("div", { class: "hub-setup-row" }, row(t("Microphone"), null, micSelect)),
    h("div", { class: "hub-setup-row" }, modelRow),
  );

  const testBox = createDictationTestBox(key);
  const rightCol = h(
    "div",
    { class: "hub-mic-sandbox" },
    micTest.el,
    testBox.el,
  );

  const section = card(
    h("h2", { class: "hub-setup-title", text: "Configurar ditado local" }),
    h("div", { class: "hub-setup-grid" }, leftCol, rightCol),
  );
  section.classList.add("hub-setup-card");
  section.setAttribute("aria-label", t("Dictate anywhere on your computer"));
  return section;
}
