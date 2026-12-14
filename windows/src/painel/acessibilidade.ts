// Primitivos acessíveis compartilhados pelo painel grande: rótulos contextuais,
// cabeçalhos semânticos de painel e seção, e grupos nomeados de filtros.
// Todo texto dinâmico passa por textContent / atributos via h(), nunca HTML.

import { h, svg } from "../views/dom";

/** Monta um rótulo contextual "<ação>: <assunto>", recaindo para "<ação>" quando vazio. */
export function itemActionLabel(
  action: string,
  subject: string,
  detail?: string,
): string {
  const trimmed = subject.trim();
  if (!trimmed) return action;
  const trimmedDetail = detail?.trim();
  return trimmedDetail
    ? `${action}: ${trimmed}, ${trimmedDetail}`
    : `${action}: ${trimmed}`;
}

/** Cabeçalho principal de painel (.pn-pane-head) com ícone opcional e <h2> semântico. */
export function paneHead(
  title: string,
  iconPath?: string | null,
  iconSize = 22,
): HTMLElement {
  return h(
    "div",
    { class: "pn-pane-head" },
    iconPath ? svg(iconPath, iconSize, { stroke: 1.7 }) : null,
    h("h2", { class: "pn-pane-title", text: title }),
  );
}

/** Cabeçalho semântico de seção (.pn-group) com <h3> e contagem opcional. */
export function sectionHeading(title: string, count?: number): HTMLElement {
  return h(
    "div",
    { class: "pn-group" },
    h("h3", { text: title }),
    count !== undefined
      ? h("span", { class: "pn-group-count", text: String(count) })
      : null,
  );
}

/** Agrupa botões/chips de filtro sob role="group" com nome acessível obrigatório. */
export function filterGroup(
  label: string,
  className: string,
  ...buttons: (HTMLElement | null)[]
): HTMLElement {
  const el = h("div", {
    class: className,
    role: "group",
    "aria-label": label,
  });
  for (const button of buttons) if (button) el.append(button);
  return el;
}
