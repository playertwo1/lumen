// O botão "Copiar código" das mensagens do WhatsApp e das prévias de e-mail: só aparece quando o texto
// traz um código de verificação (core/codigo-verificacao.ts) e só copia no clique do dono.

import { h, svg } from "./dom";
import { ICONS } from "./icons";
import { Bridge } from "../core/bridge";
import { codigoDoTexto } from "../core/codigo-verificacao";

/** O botão para o código achado em `texto` (e `titulo`), ou `null` quando não há código. */
export function botaoCopiarCodigo(
  texto: string,
  titulo = "",
): HTMLElement | null {
  const code = codigoDoTexto(titulo, texto);
  if (!code) return null;
  const rotulo = h("span", { text: "Copiar código" });
  const botao = h(
    "button",
    {
      class: "link-btn av-code-btn",
      title: "Copiar o código de verificação",
      "aria-label": "Copiar o código de verificação",
      onclick: async (event: Event) => {
        event.stopPropagation();
        const ok = await Bridge.avisosWindowsCopy(code);
        rotulo.textContent = ok ? "Copiado" : "Não foi possível copiar";
        window.setTimeout(() => {
          rotulo.textContent = "Copiar código";
        }, 2500);
      },
    },
    svg(ICONS.copy, 11),
    rotulo,
  );
  return botao;
}
