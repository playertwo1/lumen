// A pílula de uma sessão ou integração, a mesma da visão geral da ilha e do painel grande.

import { h, svg } from "./dom";
import { ICONS } from "./icons";
import type { AgentTask } from "../core/state";
import { pillDefinition } from "../core/pills";
import { createMiniBot } from "../mochi/minibots";

/** A pílula de uma sessão ou integração (o par de bússola e nome); `onPick` é o clique. */
export function buildPill(
  task: AgentTask,
  onPick: () => void,
): HTMLButtonElement {
  const label =
    task.id === "integration_claude"
      ? (pillDefinition(task.id)?.name ?? task.name)
      : task.name;
  const canvas = createMiniBot(task, 24);
  const pill = h(
    "button",
    { type: "button", class: "pill", onclick: onPick },
    canvas,
    h("span", { class: "lbl", text: label }),
  );
  pill.style.borderColor = `${task.color}24`;
  pill.addEventListener("mouseenter", () => {
    pill.style.background = `${task.color}2e`;
    pill.style.borderColor = `${task.color}8c`;
    pill.style.boxShadow = `0 2px 10px ${task.color}59`;
    (pill.querySelector(".lbl") as HTMLElement).style.color = lighten(
      task.color,
      0.3,
    );
  });
  pill.addEventListener("mouseleave", () => {
    pill.style.background = "";
    pill.style.borderColor = `${task.color}24`;
    pill.style.boxShadow = "";
    (pill.querySelector(".lbl") as HTMLElement).style.color = "";
  });

  if (task.pillBadge) {
    const colors = {
      approval: "#F5A524",
      finished: "#22C55E",
      error: "#F4505E",
    } as const;
    const icons = {
      approval: ICONS.bang,
      finished: ICONS.check,
      error: ICONS.xmark,
    } as const;
    const inner = h(
      "i",
      { style: `background:${colors[task.pillBadge]}` },
      svg(icons[task.pillBadge], 6, {
        stroke: task.pillBadge === "finished" ? 3 : 0,
      }),
    );
    const badge = h("div", { class: "pill-badge" }, inner);
    badge.style.boxShadow = `0 0 4px ${colors[task.pillBadge]}99`;
    pill.append(badge);
  }
  return pill;
}

function lighten(hex: string, amount: number): string {
  const v = parseInt(hex.replace("#", ""), 16);
  const c = [(v >> 16) & 255, (v >> 8) & 255, v & 255].map((x) =>
    Math.min(255, Math.round(x + amount * 255)),
  );
  return `rgb(${c[0]},${c[1]},${c[2]})`;
}
