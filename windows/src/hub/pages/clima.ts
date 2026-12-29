// Página "Clima" do Hub: o clima da ilha começa desligado. O dono digita uma cidade, a lista vem da
// geocodificação do Open-Meteo e um clique escolhe; só então a ilha mostra a temperatura, o ícone e o
// aviso de "chuva em ~30 min". Nada de coordenada, chave ou endereço digitado: a busca é por nome.
// A rede só roda na busca (o que o dono digitou) e, depois da escolha, na previsão (cache de 30 min).
// Frases em português puro, escritas direto (sem passar por `t`).

import {
  announce,
  type LiveBannerSlot,
  liveBannerSlot,
  statusBanner,
} from "../../core/live-region";
import { redrawPreservingFocus } from "../../views/a11y";
import { h } from "../../views/dom";
import {
  IlhaBridge,
  weatherEmoji,
  weatherLine,
  type Weather,
  type WeatherDay,
  type WeatherCity,
  type WeatherConfig,
} from "../../core/ilha-info";
import type { HubContext } from "../shell";
import { button, card, row, segmented, setContextualLabel } from "../ui";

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
  let timer: number | null = null;
  let token = 0;
  let forecastToken = 0;
  let left = false;

  async function drawCurrent() {
    let preview: LiveBannerSlot | null = null;
    redrawPreservingFocus(
      current,
      () => {
        if (!config.city) {
          current.append(
            row(
              "Clima desligado",
              "Nenhuma conexão é feita enquanto não houver uma cidade escolhida.",
            ),
          );
          return;
        }
        const city = config.city;
        const unit = segmented<"c" | "f">(
          [
            ["c", "°C"],
            ["f", "°F"],
          ],
          config.unit,
          (unit) => {
            void IlhaBridge.weatherUnit(unit).then((result) => {
              if (!result.ok) {
                status.show(result.error, {
                  politeness: "assertive",
                  force: true,
                });
                void drawCurrent();
                return;
              }
              config = result.value;
              status.clear();
              void drawCurrent();
            });
          },
        );
        for (const btn of unit.querySelectorAll("button")) {
          const val = btn.getAttribute("data-value");
          if (val) btn.setAttribute("data-focus-key", `clima-unit-${val}`);
        }
        const off = button(
          "Desligar",
          () => {
            void IlhaBridge.weatherOff().then((result) => {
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
            });
          },
          "",
          true,
        );
        off.setAttribute("data-focus-key", "clima-off");
        const label = [city.name, city.region].filter(Boolean).join(", ");
        const slot = liveBannerSlot({ class: "detail", politeness: "polite" });
        slot.show("Lendo a previsão…", { silent: true });
        preview = slot;
        current.append(
          row("Cidade escolhida", label, unit, off),
          h("div", { class: "hub-row" }, slot.el),
        );
      },
      { fallback: () => input },
    );
    if (!config.city || !preview) return;
    const mineForecast = ++forecastToken;
    const forecast = await IlhaBridge.weather();
    if (left || mineForecast !== forecastToken) return;
    (preview as LiveBannerSlot).show(
      forecast.ok && forecast.value
        ? weatherLine(forecast.value as Weather, Date.now())
        : "Sem previsão agora. A ilha tenta de novo mais tarde.",
      { politeness: "polite" },
    );
    const days =
      forecast.ok && forecast.value
        ? ((forecast.value as Weather).days ?? [])
        : [];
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
    if (!forecast.ok || !forecast.value) {
      const retry = button(
        "Tentar de novo",
        () => void drawCurrent(),
        "",
        true,
      );
      retry.setAttribute("data-focus-key", "clima-retry");
      current.append(h("div", { class: "hub-row" }, retry));
    }
  }

  function drawResults(list: WeatherCity[]) {
    redrawPreservingFocus(
      results,
      () => {
        results.hidden = false;
        if (!list.length) {
          results.append(
            statusBanner({
              class: "hub-note",
              text: "Nenhuma cidade encontrada. Tente só o nome da cidade.",
            }),
          );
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
              void IlhaBridge.weatherChoose(city, config.unit).then(
                (result) => {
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
                  results.hidden = true;
                  input.value = "";
                  if (hadFocus) input.focus();
                  void drawCurrent();
                },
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
  const loaded = await IlhaBridge.weatherConfig();
  if (loaded.ok && loaded.value && typeof loaded.value === "object") {
    config = {
      city: loaded.value.city ?? null,
      unit: loaded.value.unit === "f" ? "f" : "c",
    };
  }
  await drawCurrent();
}
