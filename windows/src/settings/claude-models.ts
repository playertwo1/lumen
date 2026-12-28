import { Bridge, type ModelInfo } from "../core/bridge";
import { liveBannerSlot } from "../core/live-region";
import { userErrorText } from "../core/user-error";
import { h, clear } from "../views/dom";
import { t } from "../i18n/runtime";

// Verified against Anthropic's catalog. Account discovery replaces these
// choices when a key is present; never replace a saved model automatically.
export const CLAUDE_MODELS: ModelInfo[] = [
  { id: "claude-sonnet-5-5", label: "Claude Sonnet 5.5" },
  { id: "claude-opus-5-5", label: "Claude Opus 5.5" },
  { id: "claude-haiku-5-5", label: "Claude Haiku 5.5" },
  { id: "claude-fable-5-1", label: "Claude Fable 5.1" },
];

export function claudeModelControl(
  saved: () => string,
  save: (id: string) => Promise<void>,
) {
  const select = h("select", { "aria-label": t("Model") }) as HTMLSelectElement;
  const refresh = h("button", { text: t("Refresh") }) as HTMLButtonElement;
  const feedback = liveBannerSlot({ class: "hint" });
  const element = h(
    "div",
    {},
    h(
      "div",
      { class: "row" },
      h("label", { text: t("Model") }),
      select,
      refresh,
    ),
    feedback.el,
  );
  let models = CLAUDE_MODELS;
  let hasKey = false,
    loading = false,
    saving = false,
    generation = 0;
  let loadError = "",
    saveError = "";

  function controls() {
    select.disabled = saving;
    refresh.disabled = !hasKey || loading || saving;
    const err = saveError || loadError;
    if (err) {
      feedback.show(err, { politeness: "assertive" });
    } else if (loading) {
      feedback.show(t("Loading models…"), { politeness: "polite" });
    } else {
      feedback.clear();
    }
  }
  function render() {
    clear(select);
    const choices = new Map(models.map((model) => [model.id, model.label]));
    const current = saved();
    if (current && !choices.has(current)) choices.set(current, current);
    for (const [id, label] of choices)
      select.append(h("option", { value: id, text: label }));
    select.value = current;
    controls();
  }
  async function reload(present = hasKey) {
    hasKey = present;
    const request = ++generation;
    loading = present;
    loadError = "";
    controls();
    if (!present) {
      models = CLAUDE_MODELS;
      if (!saving) render();
      return;
    }
    try {
      // Explicit API discovery must not be redirected by a Claude Code
      // subscription switch. Credentials stay entirely in the native client.
      const received = await Bridge.claudeApiModels();
      if (request !== generation) return;
      models = received;
    } catch (error) {
      if (request !== generation) return;
      loadError = userErrorText(
        error,
        "Não foi possível carregar os modelos do Claude.",
        { context: "settings.claudeModels.load" },
      );
    } finally {
      if (request === generation) {
        loading = false;
        if (!saving) render();
        controls();
      }
    }
  }
  select.addEventListener("change", async () => {
    if (saving) return;
    const next = select.value;
    if (!next || next === saved()) return;
    saving = true;
    saveError = "";
    controls();
    try {
      await save(next);
    } catch (error) {
      saveError = userErrorText(
        error,
        "Não foi possível salvar o modelo selecionado.",
        { context: "settings.claudeModels.save" },
      );
    } finally {
      saving = false;
      render();
    }
  });
  refresh.addEventListener("click", () => {
    if (!refresh.disabled) void reload();
  });
  render();
  return { element, reload };
}
