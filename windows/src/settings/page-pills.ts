// Notch Settings -> Pills page (lazy-loaded).

import { Bridge } from "../core/bridge";
import {
  availablePills,
  chooseMainPill,
  isComingSoon,
  mainPillChoices,
  PILL_CATEGORIES,
  type PillDefinition,
  requiredKeys,
  toggleDeclared,
} from "../core/pills";
import { anchor } from "../hub/ui";
import { t } from "../i18n/i18n";
import { redrawPreservingFocus } from "../views/a11y";
import { h } from "../views/dom";
import { colorDot } from "./colors";
import {
  declaredChanged,
  MAX_ACTIVE,
  pickColor,
  settingsState,
  whenOrcaAnswers,
} from "./context";
import { labeledRow } from "./parts";

/**
 * The tools you use (Mac 0.1.1–0.1.2): pick the main workspace tool, which is
 * always on and takes no slot, and declare the agents and chat providers you
 * want as pills. Services are declared in Integrations below, next to their keys.
 */
function activePillsSection(connected: Record<string, boolean>): HTMLElement {
  const slots = h("div", { class: "hint" });
  const main = h("select", {}) as HTMLSelectElement;
  for (const def of mainPillChoices())
    main.append(h("option", { value: def.id, text: def.name }));
  main.addEventListener("change", () => {
    const next = chooseMainPill(settingsState.settings, main.value);
    if (!next) return;
    settingsState.settings.mainPill = next.mainPill;
    settingsState.settings.activeIntegrations = next.activeIntegrations;
    declaredChanged();
  });
  const groups = h("div", {
    style: "display:flex;flex-direction:column;gap:12px",
  });

  /** Why a pill would show nothing yet, as on the Mac's row. */
  function hint(def: PillDefinition): string | null {
    if (isComingSoon(def.id)) return t("Coming soon");
    if (def.connect.kind === "hooks" && !connected[def.id])
      return t("Hooks not installed");
    if (requiredKeys(def.connect).length > 0 && !connected[def.id])
      return t("Key not configured");
    if (
      def.connect.kind === "server" &&
      !settingsState.settings[def.connect.field]
    )
      return t("Not connected");
    return null;
  }

  function row(def: PillDefinition): HTMLElement {
    const isMain = def.id === settingsState.settings.mainPill;
    const on = settingsState.settings.activeIntegrations.includes(def.id);
    const full =
      !isMain &&
      !on &&
      settingsState.settings.activeIntegrations.length >= MAX_ACTIVE;
    const nameId = `settings-pill-name-${def.id}`;
    const dot = colorDot(
      def,
      "width:10px;height:10px",
      () => settingsState.settings.pillColors,
      pickColor,
    );
    dot.setAttribute("data-focus-key", `pill-color-${def.id}`);
    const el = h(
      "div",
      { class: full ? "pill-row full" : "pill-row" },
      dot,
      h("span", { class: "name", id: nameId, text: def.name }),
    );
    if (isMain) {
      el.append(h("span", { class: "state", text: t("Main") }));
      return el;
    }
    const why = hint(def);
    const stateId = why ? `settings-pill-state-${def.id}` : undefined;
    el.append(
      h("span", {
        class: "state",
        ...(stateId ? { id: stateId } : {}),
        text: why ?? "",
      }),
    );
    const sw = h("button", {
      type: "button",
      role: "switch",
      class: on ? "switch on" : "switch",
      "aria-checked": on,
      "aria-labelledby": nameId,
      ...(stateId ? { "aria-describedby": stateId } : {}),
      "data-focus-key": `pill-switch-${def.id}`,
    }) as HTMLButtonElement;
    sw.disabled = full;
    sw.addEventListener("click", () => {
      const next = toggleDeclared(settingsState.settings, def.id);
      if (!next) return;
      settingsState.settings.activeIntegrations = next;
      declaredChanged();
    });
    el.append(sw);
    return el;
  }

  function draw() {
    const used = settingsState.settings.activeIntegrations.length;
    slots.textContent = t(
      "{used}/{max} slots in use — the main tool doesn't take one.",
      { used, max: MAX_ACTIVE },
    );
    slots.classList.toggle("full", used >= MAX_ACTIVE);
    main.value = settingsState.settings.mainPill;
    redrawPreservingFocus(
      groups,
      () => {
        for (const cat of PILL_CATEGORIES) {
          if (cat.id === "service") continue;
          const pills = availablePills().filter((p) => p.category === cat.id);
          if (pills.length === 0) continue;
          groups.append(
            h(
              "div",
              { class: "pill-group" },
              h("h3", { text: t(cat.title) }),
              ...pills.map(row),
            ),
          );
        }
      },
      { fallback: () => main },
    );
  }
  settingsState.declaredViews.push(draw);
  draw();

  return anchor(
    "pills.main",
    h(
      "section",
      {},
      h("h2", {}, h("span", { text: t("Active pills") })),
      h("div", {
        class: "hint",
        text: t(
          "Choose the tools you use. Coucou only shows what you declare here.",
        ),
      }),
      slots,
      labeledRow(t("Main tool"), main),
      groups,
    ),
  );
}

export async function buildPillsPage(
  container: HTMLElement,
): Promise<(() => HTMLElement[]) | null> {
  const keyPills = availablePills().filter(
    (def) => requiredKeys(def.connect).length > 0,
  );
  const uniqueKeys = [
    ...new Set(keyPills.flatMap((def) => requiredKeys(def.connect))),
  ];
  const [agentHooks, keyEntries, { orcaTabsSections }] = await Promise.all([
    Bridge.agentHooksStatus(),
    Promise.all(
      uniqueKeys.map(
        async (key) => [key, (await Bridge.keyReady(key)) ?? false] as const,
      ),
    ),
    import("./orca"),
  ]);
  if (settingsState.root !== container) return null;
  const keyReadyMap = Object.fromEntries(keyEntries);
  const connected: Record<string, boolean> = { ...(agentHooks ?? {}) };
  for (const def of keyPills) {
    connected[def.id] = requiredKeys(def.connect).every(
      (key) => keyReadyMap[key] ?? false,
    );
  }
  const orca = Bridge.orcaState();
  return () => [
    activePillsSection(connected),
    whenOrcaAnswers(orca, h("div"), orcaTabsSections),
  ];
}
