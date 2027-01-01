// Página "Clima" do Hub: o clima da ilha começa desligado. O dono digita uma cidade, a lista vem da
// geocodificação do Open-Meteo e um clique escolhe; só então a ilha mostra a temperatura, o ícone e o
// aviso de "chuva em ~30 min". Nada de coordenada, chave ou endereço digitado: a busca é por nome.
// A rede só roda na busca (o que o dono digitou) e, depois da escolha, na previsão (cache de 30 min).
// Frases em português puro, escritas direto (sem passar por `t`).

import {
  IlhaBridge,
  type Weather,
  type WeatherCity,
  type WeatherConfig,
  type WeatherDay,
  weatherEmoji,
  weatherLine,
} from "../../core/ilha-info";
import {
  announce,
  type LiveBannerSlot,
  liveBannerSlot,
} from "../../core/live-region";
import { redrawPreservingFocus } from "../../views/a11y";
import { h } from "../../views/dom";
import type { HubContext } from "../shell";
import {
  button,
  card,
  createAsyncActionGuard,
  emptyState,
  errorState,
  loadingState,
  row,
  segmented,
  setContextualLabel,
  syncSegmented,
} from "../ui";

const SEARCH_DELAY_MS = 400;
const WEEKDAYS = ["dom", "seg", "ter", "qua", "qui", "sex", "sáb"];

/** "hoje", "amanhã" ou o dia da semana; a data vem da cidade, então não passa por fuso. */
function dayName(date: string, index: number): string {
  if (index === 0) return "Hoje";
  if (index === 1) return "Amanhã";
  const [y, m, d] = date.split("-").map(Number);
  return WEEKDAYS[new Date(Date.UTC(y, m - 1, d)).getUTCDay()] ?? date;
}

function dayCard(day: WeatherDay, index: number, unit: string): HTMLElement {
  const rain =
    day.rainPct != null && day.rainPct >= 20 ? `Chuva ${day.rainPct}%` : "";
  const card = h(
    "div",
    {
      class: "clima-day",
      title: day.label,
      role: "listitem",
      "aria-label": `${dayName(day.date, index)}: ${day.label}, máxima ${day.max}°, mínima ${day.min}°${rain ? `, chance de chuva ${day.rainPct}%` : ""}`,
    },
    h("div", { class: "clima-day-name", text: dayName(day.date, index) }),
    h("div", {
      class: "clima-day-icon",
      "aria-hidden": "true",
      text: weatherEmoji(day.icon),
    }),
    h(
      "div",
      { class: "clima-day-temp" },
      h("strong", { text: `${day.max}°` }),
      h("span", { text: ` ${day.min}°` }),
    ),
    h("div", { class: "clima-day-rain", text: rain }),
  );
  card.dataset.unit = unit;
  return card;
}

export async function climaPage(page: HTMLElement, ctx: HubContext) {
  page.append(
    ctx.hero(
      "clima",
      "Clima",
      "A temperatura e um aviso de chuva na ilha. Começa desligado: escolha a cidade para ligar.",
      [],
      true,
    ),
  );
  const status = liveBannerSlot({ class: "hub-note" });
  const current = h("div", { class: "hub-card" });
  const results = h("div", { class: "hub-card" });
  results.hidden = true;
  const input = h("input", {
    type: "search",
    class: "hub-input",
    placeholder: "Buscar cidade",
    "aria-label": "Buscar cidade",
    autocomplete: "off",
    spellcheck: "false",
    maxlength: "80",
  }) as HTMLInputElement;
  const searchCard = card(
    row("Cidade", "Digite o nome e clique na cidade certa na lista.", input),
  );
  page.append(
    status.el,
    current,
    searchCard,
    results,
    h("div", {
      class: "hub-note",
      text: "Dados do Open-Meteo.com (CC BY 4.0). A cidade fica só neste computador.",
    }),
  );

  let config: WeatherConfig = { city: null, unit: "c" };
  let configError: string | null = null;
  let timer: number | null = null;
  let token = 0;
  let forecastToken = 0;
  let left = false;
  let activeCurrentControls: HTMLButtonElement[] = [];
  let activeChooseButtons: HTMLButtonElement[] = [];
  const mutationGuard = createAsyncActionGuard(() => [
    ...activeCurrentControls,
    ...activeChooseButtons,
  ]);

  async function loadConfig() {
    const loadingCard = loadingState("Carregando clima…");
    loadingCard.classList.add("hub-state-compact");
    loadingCard.append(
      h("div", {
        class: "hub-sk",
        "aria-hidden": "true",
        style: "height:12px;width:52%;margin-top:6px",
      }),
    );
    current.replaceChildren(loadingCard);
    const loaded = await IlhaBridge.weatherConfig();
    if (left) return;
    if (!loaded.ok) {
      configError = loaded.error;
      await drawCurrent();
      return;
    }
    configError = null;
    if (loaded.value && typeof loaded.value === "object") {
      config = {
        city: loaded.value.city ?? null,
        unit: loaded.value.unit === "f" ? "f" : "c",
      };
    }
    await drawCurrent();
  }

  async function drawCurrent() {
    const mineForecast = ++forecastToken;
    let preview: LiveBannerSlot | null = null;
    let previewRow: HTMLElement | null = null;
    let forecastSkeleton: HTMLElement | null = null;
    redrawPreservingFocus(
      current,
      () => {
        activeCurrentControls = [];
        if (configError) {
          const errCard = errorState(
            "Não foi possível carregar o clima",
            configError,
            () => void loadConfig(),
            "Tentar de novo",
          );
          errCard.classList.add("hub-state-compact");
          current.append(errCard);
          return;
        }
        if (!config.city) {
          const empty = emptyState(
            "Clima desligado",
            "Nenhuma conexão é feita enquanto não houver uma cidade escolhida.",
          );
          empty.classList.add("hub-state-compact");
          current.append(empty);
          return;
        }
        const city = config.city;
        const unitButtons: HTMLButtonElement[] = [];
        const unit = segmented<"c" | "f">(
          [
            ["c", "°C"],
            ["f", "°F"],
          ],
          config.unit,
          (nextUnit) => {
            if (mutationGuard.busy) {
              syncSegmented(unit, config.unit);
              return;
            }
            if (nextUnit === config.unit) return;
            const clickedBtn = unitButtons.find(
              (btn) => btn.getAttribute("data-value") === nextUnit,
            );
            void mutationGuard.run(
              async () => {
                const result = await IlhaBridge.weatherUnit(nextUnit);
                if (left) return;
                if (!result.ok) {
                  syncSegmented(unit, config.unit);
                  status.show(result.error, {
                    politeness: "assertive",
                    force: true,
                  });
                  return;
                }
                config = result.value;
                status.clear();
                void drawCurrent();
              },
              { button: clickedBtn },
            );
          },
        );
        for (const btn of unit.querySelectorAll("button")) {
          const val = btn.getAttribute("data-value");
          if (val) btn.setAttribute("data-focus-key", `clima-unit-${val}`);
          unitButtons.push(btn as HTMLButtonElement);
        }
        const off = button(
          "Desligar",
          () => {
            if (mutationGuard.busy) return;
            void mutationGuard.run(
              async () => {
                const result = await IlhaBridge.weatherOff();
                if (left) return;
                if (!result.ok) {
                  status.show(result.error, {
                    politeness: "assertive",
                    force: true,
                  });
                  return;
                }
                config = result.value;
                status.show("Clima desligado.", {
                  politeness: "polite",
                  force: true,
                });
                void drawCurrent();
              },
              { button: off },
            );
          },
          "",
          true,
        );
        off.setAttribute("data-focus-key", "clima-off");
        activeCurrentControls = [...unitButtons, off];
        const label = [city.name, city.region].filter(Boolean).join(", ");
        const slot = liveBannerSlot({ class: "detail", politeness: "polite" });
        slot.show("Lendo a previsão…", { silent: true });
        preview = slot;
        const pRow = h("div", { class: "hub-row" }, slot.el);
        previewRow = pRow;
        const sk = h(
          "div",
          {
            class: "hub-state hub-state-loading hub-state-compact",
            "aria-hidden": "true",
          },
          h("div", { class: "hub-sk", style: "height:12px;width:60%" }),
        );
        forecastSkeleton = sk;
        current.append(row("Cidade escolhida", label, unit, off), pRow, sk);
      },
      { fallback: () => input },
    );
    if (configError || !config.city || !preview) return;
    const forecast = await IlhaBridge.weather();
    if (left || mineForecast !== forecastToken) return;
    (forecastSkeleton as HTMLElement | null)?.remove();
    const weather =
      forecast.ok && forecast.value ? (forecast.value as Weather) : null;
    if (!weather) {
      (preview as LiveBannerSlot).clear();
      (previewRow as HTMLElement | null)?.remove();
      const errCard = errorState(
        "Sem previsão agora",
        "A ilha tenta de novo mais tarde.",
        () => void drawCurrent(),
        "Tentar de novo",
      );
      errCard.classList.add("hub-state-compact");
      const retryBtn = errCard.querySelector("button");
      retryBtn?.setAttribute("data-focus-key", "clima-retry");
      current.append(errCard);
      return;
    }
    (preview as LiveBannerSlot).show(weatherLine(weather, Date.now()), {
      politeness: "polite",
    });
    const days = weather.days ?? [];
    if (days.length) {
      current.append(
        h(
          "div",
          { class: "hub-row" },
          h(
            "div",
            {
              class: "clima-days",
              role: "list",
              "aria-label": "Próximos dias",
            },
            ...days.map((day, i) => dayCard(day, i, config.unit)),
          ),
        ),
      );
    }
  }

  function drawResults(list: WeatherCity[]) {
    redrawPreservingFocus(
      results,
      () => {
        activeChooseButtons = [];
        results.hidden = false;
        if (!list.length) {
          announce("Nenhuma cidade encontrada. Tente só o nome da cidade.", {
            politeness: "polite",
          });
          const empty = emptyState(
            "Nenhuma cidade encontrada",
            "Tente só o nome da cidade.",
          );
          empty.classList.add("hub-state-compact");
          results.append(empty);
          return;
        }
        announce(
          list.length === 1
            ? "1 cidade encontrada."
            : `${list.length} cidades encontradas.`,
          { politeness: "polite" },
        );
        for (const [index, city] of list.entries()) {
          const detail = city.region || null;
          const chooseBtn = button(
            "Escolher",
            () => {
              if (mutationGuard.busy) return;
              void mutationGuard.run(
                async () => {
                  const result = await IlhaBridge.weatherChoose(
                    city,
                    config.unit,
                  );
                  if (left) return;
                  if (!result.ok) {
                    status.show(result.error, {
                      politeness: "assertive",
                      force: true,
                    });
                    return;
                  }
                  config = result.value;
                  status.show(`Clima ligado para ${city.name}.`, {
                    politeness: "polite",
                    force: true,
                  });
                  const hadFocus = results.contains(
                    document.activeElement as Node | null,
                  );
                  activeChooseButtons = [];
                  results.hidden = true;
                  input.value = "";
                  if (hadFocus) input.focus();
                  void drawCurrent();
                },
                { button: chooseBtn },
              );
            },
            "primary",
            true,
          );
          chooseBtn.setAttribute("data-focus-key", `clima-result-${index}`);
          setContextualLabel(
            chooseBtn,
            "Escolher",
            [city.name, city.region].filter(Boolean).join(", "),
          );
          activeChooseButtons.push(chooseBtn);
          results.append(row(city.name, detail, chooseBtn));
        }
      },
      { fallback: () => input },
    );
  }

  input.addEventListener("input", () => {
    if (timer != null) window.clearTimeout(timer);
    const query = input.value.trim();
    if (query.length < 2) {
      // Um pedido em andamento já não vale: quando ele voltar, não reabre a lista.
      token++;
      activeChooseButtons = [];
      results.hidden = true;
      return;
    }
    const mine = ++token;
    timer = window.setTimeout(() => {
      void IlhaBridge.weatherSearch(query).then((result) => {
        if (mine !== token) return;
        if (!result.ok) {
          status.show(result.error, { politeness: "assertive", force: true });
          return;
        }
        status.clear();
        drawResults(result.value);
      });
    }, SEARCH_DELAY_MS);
  });

  ctx.onLeave = () => {
    left = true;
    if (timer != null) window.clearTimeout(timer);
    token++;
    forecastToken++;
  };
  await loadConfig();
}
