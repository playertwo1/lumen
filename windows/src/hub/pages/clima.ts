// Página "Clima" do Hub: o clima da ilha começa desligado. O dono digita uma cidade, a lista vem da
// geocodificação do Open-Meteo e um clique escolhe; só então a ilha mostra a temperatura, o ícone e o
// aviso de "chuva em ~30 min". Nada de coordenada, chave ou endereço digitado: a busca é por nome.
// A rede só roda na busca (o que o dono digitou) e, depois da escolha, na previsão (cache de 30 min).
// Frases em português puro, escritas direto (sem passar por `t`).

import { liveBannerSlot } from "../../core/live-region";
import { clear, h } from "../../views/dom";
import {
  IlhaBridge,
  weatherLine,
  type Weather,
  type WeatherCity,
  type WeatherConfig,
} from "../../core/ilha-info";
import type { HubContext } from "../shell";
import { button, card, row, segmented } from "../ui";

const SEARCH_DELAY_MS = 400;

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

  async function drawCurrent() {
    clear(current);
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
    const label = [city.name, city.region].filter(Boolean).join(", ");
    const preview = h("div", { class: "detail", text: "Lendo a previsão…" });
    current.append(
      row("Cidade escolhida", label, unit, off),
      h("div", { class: "hub-row" }, preview),
    );
    const forecast = await IlhaBridge.weather();
    preview.textContent =
      forecast.ok && forecast.value
        ? weatherLine(forecast.value as Weather, Date.now())
        : "Sem previsão agora. A ilha tenta de novo mais tarde.";
  }

  function drawResults(list: WeatherCity[]) {
    clear(results);
    results.hidden = false;
    if (!list.length) {
      results.append(
        h("div", {
          class: "hub-note",
          text: "Nenhuma cidade encontrada. Tente só o nome da cidade.",
        }),
      );
      return;
    }
    for (const city of list) {
      const detail = city.region || null;
      results.append(
        row(
          city.name,
          detail,
          button(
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
                  results.hidden = true;
                  input.value = "";
                  void drawCurrent();
                },
              );
            },
            "primary",
            true,
          ),
        ),
      );
    }
  }

  input.addEventListener("input", () => {
    if (timer != null) window.clearTimeout(timer);
    const query = input.value.trim();
    if (query.length < 2) {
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
    if (timer != null) window.clearTimeout(timer);
    token++;
  };
  const loaded = await IlhaBridge.weatherConfig();
  if (loaded.ok) config = loaded.value;
  await drawCurrent();
}
