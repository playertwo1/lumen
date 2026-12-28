// O cartão "Avisos do Windows": o que Telegram, Teams, Discord, bancos e qualquer app mostram na central
// de notificações, lido pelo Lumen (src-tauri/src/avisos_windows) e posto na ilha como mensagens.
//
// Uma linha por aviso (app, tempo, título e o começo do texto). Um código de verificação achado no aviso
// ganha o botão "Copiar código": copia só no clique. O "x" tira o aviso da ilha (não da central do
// Windows). Quando a ilha ficou calada (tela bloqueada, apresentação...), um resumo "Enquanto você estava
// fora: N avisos" abre numa lista agrupada por app e conversa.
//
// Montado uma vez e sincronizado no lugar, como o cartão do WhatsApp.

import { h, svg, clear, describeControl, dot } from "./dom";
import { liveBannerSlot } from "../core/live-region";
import { ICONS } from "./icons";
import { Bridge } from "../core/bridge";
import {
  AVISOS_WINDOWS_COLOR,
  AVISOS_WINDOWS_ID,
  AvisosWindows,
  cartaoVazio,
  codigoDoAviso,
  type AvisoWindows,
} from "../core/avisos-windows";
import { resumoTitulo } from "../core/atencao";
import { State } from "../core/state";
import { timeAgo } from "../core/time-ago";
import { language } from "../i18n/runtime";

export interface AvisosCardHost {
  openSettings(): void;
}

export interface AvisosCard {
  el: HTMLElement;
  sync(): void;
}

function inicial(nome: string): string {
  const letra = [...nome.trim()][0];
  return letra ? letra.toUpperCase() : "?";
}

export function buildAvisosWindowsCard(host: AvisosCardHost): AvisosCard {
  const count = h("span", { class: "wa-unread av-count" });
  const head = h(
    "div",
    { class: "int-head" },
    dot(AVISOS_WINDOWS_COLOR, 7),
    h("b", { text: "Avisos do Windows" }),
    count,
  );
  const body = h("div", { class: "wa-list-body av-body" });
  const status = liveBannerSlot({
    class: "wa-read-status",
    politeness: "polite",
    attrs: { tabindex: "-1" },
  });
  const el = h(
    "div",
    { class: "int-card wa-card av-card" },
    h("div", { class: "wa-list" }, head, body, status.el),
  );

  let key = "";
  /** Os ids cujo botão acabou de copiar: o texto vira "Copiado" por um instante. */
  const copiados = new Set<string>();

  async function copiar(id: string, code: string) {
    const ok = await Bridge.avisosWindowsCopy(code);
    status.show(ok ? "Código copiado." : "Não foi possível copiar o código.", {
      politeness: ok ? "polite" : "assertive",
      force: true,
    });
    if (!ok) return;
    copiados.add(id);
    key = "";
    sync();
    window.setTimeout(() => {
      copiados.delete(id);
      key = "";
      sync();
    }, 2500);
  }

  function linha(n: AvisoWindows): HTMLElement {
    const code = codigoDoAviso(n);
    const corpo = n.body.replace(/\s+/g, " ").trim();
    const r = h(
      "div",
      { class: "int-row wa-row av-row" },
      h("span", { class: "wa-avatar av-avatar", text: inicial(n.appName) }),
      h(
        "span",
        { class: "av-text" },
        h(
          "span",
          { class: "av-line1" },
          h("span", { class: "int-name wa-row-name av-app", text: n.appName }),
          h("span", {
            class: "int-ago",
            text: timeAgo(n.at, { plainUnits: true }),
          }),
        ),
        h("span", {
          class: "int-sub wa-preview av-preview",
          text: [n.title, corpo].filter((x) => x && x !== n.appName).join(": "),
        }),
      ),
    );
    if (code) {
      const copyBtn = h(
        "button",
        {
          type: "button",
          class: "link-btn av-copy",
          title: "Copiar o código de verificação",
          onclick: (event: Event) => {
            event.stopPropagation();
            void copiar(n.id, code);
          },
        },
        svg(ICONS.copy, 11),
        h("span", { text: copiados.has(n.id) ? "Copiado" : "Copiar código" }),
      );
      describeControl(
        copyBtn,
        `Código de verificação de ${n.appName}`,
        r,
        "av-copy-desc",
      );
      r.append(copyBtn);
    }
    r.append(
      h(
        "button",
        {
          class: "link-btn av-dismiss",
          title: "Tirar este aviso da ilha",
          "aria-label": `Tirar o aviso de ${n.appName} da ilha`,
          onclick: (event: Event) => {
            event.stopPropagation();
            void Bridge.avisosWindowsDismiss(n.id);
          },
        },
        svg(ICONS.xmark, 9),
      ),
    );
    return r;
  }

  function resumo(): HTMLElement | null {
    const r = AvisosWindows.resumo;
    if (!r) return null;
    const toggle = h(
      "button",
      {
        class: "int-row av-resumo-head",
        "aria-expanded": String(r.aberto),
        onclick: () => {
          r.aberto = !r.aberto;
          key = "";
          sync();
        },
      },
      svg(r.aberto ? ICONS.chevronUp : ICONS.chevronRight, 10, { stroke: 2.2 }),
      h("b", { text: resumoTitulo(r.total) }),
    );
    const box = h("div", { class: "av-resumo" }, toggle);
    if (r.aberto) {
      box.append(
        h(
          "ul",
          { class: "av-resumo-list" },
          ...r.linhas.map((l) => h("li", { text: l })),
        ),
        h("button", {
          class: "link-btn av-resumo-ok",
          text: "Entendi",
          onclick: () => {
            AvisosWindows.resumo = null;
            const task = State.tasks.find((x) => x.id === AVISOS_WINDOWS_ID);
            if (task && task.pillBadge === "finished") task.pillBadge = null;
            key = "";
            State.notify();
          },
        }),
      );
    }
    return box;
  }

  function sync() {
    const v = AvisosWindows.view;
    const r = AvisosWindows.resumo;
    const next = [
      language(),
      v.enabled,
      v.access,
      r ? `${r.total}|${r.aberto}|${r.linhas.join(",")}` : "",
      Math.floor(Date.now() / 60_000),
      ...[...copiados],
      ...v.notices.map((n) => n.id),
    ].join("~");
    if (next === key) return;
    key = next;
    count.textContent = v.notices.length > 0 ? String(v.notices.length) : "";
    count.style.display = v.notices.length > 0 ? "" : "none";
    clear(body);
    const caixa = resumo();
    if (caixa) body.append(caixa);
    if (v.notices.length === 0 && !caixa) {
      body.append(h("div", { class: "wa-empty", text: cartaoVazio(v) }));
      if (v.access !== "allowed" || !v.enabled) {
        body.append(
          h(
            "div",
            { class: "int-actions" },
            h("button", {
              class: "link-btn wa-settings",
              text: "Ajustes…",
              onclick: () => host.openSettings(),
            }),
          ),
        );
      }
    } else if (v.notices.length > 0) {
      body.append(
        h("div", { class: "int-rows wa-rows" }, ...v.notices.map(linha)),
      );
      body.append(
        h(
          "div",
          { class: "int-actions" },
          h("button", {
            class: "link-btn wa-settings",
            text: "Limpar tudo",
            onclick: () => void Bridge.avisosWindowsDismiss(""),
          }),
        ),
      );
    }
  }

  return { el, sync };
}
