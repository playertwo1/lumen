// AP03: o cartão "Observação de janela" da página Controle do PC. O dono liga a observação (só com os
// apps da lista de Controle do PC, logo acima) ou encerra. Mostra a situação e desde quando, e diz o que
// é lido. Nunca mostra o que foi lido. Sem timer: lê quando abre e quando o Rust avisa que mudou.

import { ask, type AskResult } from "../core/ask";
import { onEvent } from "../core/bridge";
import { liveBannerSlot } from "../core/live-region";
import { t } from "../i18n/runtime";
import { horaObservacao, type VisaoObservacao } from "../island/observacao";
import { h } from "../views/dom";
import type { HubContext } from "./shell";
import { button, card, label, row } from "./ui";

/** Os comandos do AP03 no Rust. Erros chegam em português, como nos outros cartões do Controle do PC. */
export const ObservacaoHub = {
  estado: () => ask<VisaoObservacao>("proativo_observacao"),
  ligar: () => ask<VisaoObservacao>("proativo_observacao_ligar"),
  encerrar: () => ask<VisaoObservacao>("proativo_observacao_encerrar"),
};

/** A frase de situação mostrada no cartão. `null` quando não deu para perguntar ao Rust. */
export function textoEstadoObservacao(visao: VisaoObservacao | null): string {
  if (!visao) return t("Observation status unavailable.");
  if (visao.situacao === "observando") {
    return t("Observing since {time}", { time: horaObservacao(visao.desdeMs) });
  }
  if (visao.situacao === "pausada") {
    return t("Observation paused since {time}", {
      time: horaObservacao(visao.desdeMs),
    });
  }
  return t("Not observing.");
}

/** O cartão com o botão que liga ou encerra. Lê o estado uma vez, ao montar, e depois a cada mudança. */
export async function observacaoCard(ctx: HubContext): Promise<HTMLElement> {
  let visao: VisaoObservacao | null = null;
  const message = liveBannerSlot({
    class: "hub-note ac-error",
    politeness: "assertive",
  });
  const status = h("div", { class: "hub-note" });
  const action = h("div", { class: "observacao-acao" });

  function draw() {
    status.textContent = textoEstadoObservacao(visao);
    status.setAttribute("data-situacao", visao?.situacao ?? "desconhecida");
    action.replaceChildren();
    if (!visao) return;
    if (visao.situacao === "encerrada") {
      action.append(
        button(
          t("Observe this session"),
          () => void acionar(ObservacaoHub.ligar),
          "primary",
        ),
      );
    } else {
      action.append(
        button(
          t("End observation"),
          () => void acionar(ObservacaoHub.encerrar),
        ),
      );
    }
  }

  async function acionar(
    acao: () => Promise<AskResult<VisaoObservacao>>,
  ): Promise<void> {
    const r = await acao();
    if (r.ok) {
      message.clear();
      visao = r.value;
    } else {
      message.show(r.error, { force: true });
    }
    draw();
  }

  const inicial = await ObservacaoHub.estado();
  visao = inicial.ok ? inicial.value : null;
  draw();

  const unlisten = await onEvent<VisaoObservacao>(
    "proativo-observacao-changed",
    (nova) => {
      visao = nova;
      draw();
    },
  );
  const anterior = ctx.onLeave;
  ctx.onLeave = () => {
    anterior?.();
    unlisten();
  };

  const explicacao = t(
    "Lumen reads only the name of the app and the title of the window in front, and only apps on the PC control list. It reads nothing else, stores nothing and sends nothing. It pauses when the screen locks or a presentation starts.",
  );
  return h(
    "div",
    { class: "observacao-hub" },
    label(t("Window observation")),
    message.el,
    card(status, row(t("Observe this session"), explicacao, action)),
  );
}
