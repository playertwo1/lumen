// Cartão reutilizável de recuperação de erro nos painéis do painel grande:
// ícone coral de alerta, mensagem em `role="alert"`, botão primário "Tentar novamente"
// e ação secundária opcional (como "Configurações" na aba GitHub).

import { h, svg } from "../views/dom";
import { alertBanner } from "../core/live-region";
import { t } from "../i18n/runtime";

const ICON_ALERT_CIRCLE =
  "M12 22a10 10 0 1 0 0-20 10 10 0 0 0 0 20ZM12 8v4m0 4h.01";

export interface PaneErrorAction {
  label: string;
  onClick: () => void;
}

export interface PaneErrorOptions {
  /** Mensagem de erro em texto puro (sempre via textContent). */
  message: string;
  /** Rótulo do botão primário de nova tentativa (padrão: `t("Retry")`). */
  retryLabel?: string;
  /** Ação executada ao clicar no botão primário. */
  onRetry: () => void;
  /** Ação secundária opcional (por exemplo, abrir Configurações). */
  secondary?: PaneErrorAction;
  /** Chave de deduplicação para anúncios de leitor de tela via `alertBanner`. */
  dedupeKey?: string;
  /** Prefixo opcional para `data-focus-key` dos botões (padrão: `dedupeKey` ou `"pane-error"`). */
  focusKeyPrefix?: string;
}

export function paneErrorView(o: PaneErrorOptions): HTMLElement {
  const icon = svg(ICON_ALERT_CIRCLE, 20, { stroke: 1.8 });
  icon.classList.add("pn-error-icon");
  icon.setAttribute("aria-hidden", "true");

  const focusPrefix = o.focusKeyPrefix ?? o.dedupeKey ?? "pane-error";

  const retryBtn = h(
    "button",
    {
      type: "button",
      class: "pn-error-btn primary",
      "data-focus-key": `${focusPrefix}:retry`,
      onclick: () => o.onRetry(),
    },
    h("span", { text: o.retryLabel ?? t("Retry") }),
  );

  const actions = h("div", { class: "pn-error-actions" }, retryBtn);
  if (o.secondary) {
    const secondary = o.secondary;
    actions.append(
      h(
        "button",
        {
          type: "button",
          class: "pn-error-btn secondary",
          "data-focus-key": `${focusPrefix}:secondary`,
          onclick: () => secondary.onClick(),
        },
        h("span", { text: secondary.label }),
      ),
    );
  }

  return h(
    "div",
    { class: "pn-error-card" },
    h(
      "div",
      { class: "pn-error-body" },
      icon,
      h(
        "div",
        { class: "pn-error-content" },
        alertBanner({
          class: "pn-error",
          text: o.message,
          ...(o.dedupeKey ? { dedupeKey: o.dedupeKey } : {}),
        }),
        actions,
      ),
    ),
  );
}
