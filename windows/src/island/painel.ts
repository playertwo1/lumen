// A ilha e o painel grande: enquanto o painel está à mostra, a ilha manda a ele o retrato das
// sessões de agentes (o que ela já sabe: nome, estado, último passo, cartão esperando) e abre o
// cartão de aprovação quando o painel pede. Com o painel fechado ou escondido a ilha não manda
// nada e não guarda timer: o aviso `painel-visible` liga e desliga tudo isto.

import { onEvent } from "../core/bridge";
import { PainelBridge, agentRows } from "../core/painel";
import { State } from "../core/state";
import type { Island } from "./island";

/** Espera para juntar várias mudanças seguidas num só retrato. */
export const PUSH_DELAY_MS = 250;

export function registerPainel(island: Island) {
  let shown = false;
  let timer: number | null = null;

  const push = () => {
    if (shown) void PainelBridge.publish(agentRows(State.tasks, State.pendingApproval, State.approvalQueue));
  };
  const schedule = () => {
    if (!shown || timer !== null) return;
    timer = window.setTimeout(() => {
      timer = null;
      push();
    }, PUSH_DELAY_MS);
  };

  State.subscribe(schedule);
  void onEvent<boolean>("painel-visible", (on) => {
    shown = on;
    if (timer !== null) window.clearTimeout(timer);
    timer = null;
    if (on) push();
  });
  // O painel pede o cartão que espera o dono; quem aprova é o clique nele.
  void onEvent<string>("painel-abrir-cartao", (pillId) => island.showCardFor(pillId));
}
