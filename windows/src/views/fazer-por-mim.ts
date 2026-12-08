// "Fazer por mim": o botão ao lado da caixa do chat que leva o dono ao agente de desktop ("No PC") ou ao
// de navegador ("Na web") sem passar pelo Hub. Ele só junta o que já existe: liga a chave e autoriza o
// app ou o site pelas mesmas pontes e validações das páginas do Hub (core/computador.ts e
// core/navegacaoweb.ts), cada coisa só depois de um clique, e manda ao chat a tarefa com o destino
// explícito. Quem executa continua sendo o cérebro, pelas ferramentas de sempre e pelo cartão de
// aprovação. Sem timer: lê a configuração ao escolher "No PC" ou "Na web" e depois de cada clique.

import { clear, h } from "./dom";
import { ComputadorBridge, comApp, nomeDeApp, type ComputadorConfig } from "../core/computador";
import { WebBridge, comDominio, dominioDe, type WebConfig } from "../core/navegacaoweb";
import { t } from "../i18n/i18n";

export type Modo = "pc" | "web";

export interface Destino {
  ligado: boolean;
  lista: string[];
}

export type Situacao =
  | { tipo: "ligar" }
  | { tipo: "sem-destino" }
  | { tipo: "invalido" }
  | { tipo: "autorizar"; alvo: string }
  | { tipo: "pronto"; alvo: string };

/** O que falta para o destino digitado valer: ligar a chave, autorizar o app ou site, ou nada. */
export function situacao(modo: Modo, destino: Destino, digitado: string): Situacao {
  if (!destino.ligado) return { tipo: "ligar" };
  if (!digitado.trim()) return { tipo: "sem-destino" };
  if (modo === "pc") {
    const nome = nomeDeApp(digitado);
    if (!nome) return { tipo: "invalido" };
    const na = destino.lista.find((a) => a.toLowerCase() === nome.toLowerCase());
    return na ? { tipo: "pronto", alvo: na } : { tipo: "autorizar", alvo: nome };
  }
  const dominio = dominioDe(digitado);
  if (!dominio) return { tipo: "invalido" };
  return destino.lista.includes(dominio) ? { tipo: "pronto", alvo: dominio } : { tipo: "autorizar", alvo: dominio };
}

/** A mensagem que vai ao chat: destino e tarefa explícitos e a ferramenta certa. `null` sem tarefa. */
export function montarMensagem(modo: Modo, alvo: string, tarefa: string): string | null {
  const limpa = tarefa.replace(/\s+/g, " ").trim();
  if (!limpa || !alvo) return null;
  if (modo === "pc") {
    return `No app ${alvo}: ${limpa} (Use as ferramentas ler_tela e agir_na_tela, só neste app.)`;
  }
  return `No site ${alvo}: ${limpa} (Use as ferramentas ler_pagina e agir_na_pagina, só neste site.)`;
}

const TEXTOS = {
  pc: {
    titulo: "No PC",
    lista: "Apps autorizados",
    vazia: "Nenhum app autorizado ainda.",
    campo: "App (da lista ou novo)",
    autorizar: "Autorizar este app",
    chave: "Pode controlar este PC",
  },
  web: {
    titulo: "Na web",
    lista: "Sites permitidos",
    vazia: "Nenhum site permitido ainda.",
    campo: "Site (da lista ou novo)",
    autorizar: "Autorizar este site",
    chave: "Pode navegar na web",
  },
} as const;

/** A mesma confirmação que a página do Hub mostra antes de ligar a chave. */
function confirmacao(modo: Modo): string {
  return modo === "pc"
    ? t("Turn on \"Can control this PC\"? Lumen will be able to read, click and type in the apps on the list below, always after your click on the card. You can turn it off here at any time.")
    : t("Turn on \"Can browse the web\"? Lumen will be able to read pages, click and fill in fields on the domains in the list below, in an isolated browser that never touches your own browser, cookies or saved passwords. Sending a form and downloading a file always ask for your click. You can turn it off here at any time.");
}

type Resposta = { ok: true; value: ComputadorConfig | WebConfig } | { ok: false; error: string };

export interface FazerPorMim {
  button: HTMLButtonElement;
  panel: HTMLElement;
  close(): void;
}

export interface FazerPorMimOpts {
  onChange(): void;
  /** Manda a mensagem ao chat, pelo mesmo caminho de quando o dono digita. */
  enviar(texto: string): void;
  /** O chat está respondendo (ou executando): a tarefa nova espera. */
  ocupado(): boolean;
}

export function fazerPorMim(opts: FazerPorMimOpts): FazerPorMim {
  const button = h("button", {
    type: "button",
    class: "mail-toggle fazer-por-mim-btn",
    title: "Pedir ao Lumen para fazer uma tarefa no PC ou na web. Cada passo espera o seu clique no cartão.",
  }, h("span", { text: "✦" }), h("span", { text: "Fazer por mim" })) as HTMLButtonElement;
  const panel = h("div", { class: "chat-attach-menu fazer-por-mim-panel" });
  panel.hidden = true;

  let modo: Modo | null = null;
  let destino: Destino = { ligado: false, lista: [] };
  let carregando = false;
  let confirmando = false;
  let aviso = "";
  let alvoDigitado = "";
  let tarefaDigitada = "";

  const alvoInput = h("input", { type: "text", class: "chat-attach-search", spellcheck: "false" }) as HTMLInputElement;
  const tarefaInput = h("input", {
    type: "text", class: "chat-attach-search", placeholder: "O que fazer?", "aria-label": "O que fazer?", spellcheck: "false",
  }) as HTMLInputElement;
  const listaBox = h("div", { class: "fazer-por-mim-lista" });
  const acaoBox = h("div", { class: "fazer-por-mim-acao" });

  const item = (texto: string, onClick: () => void) => {
    const b = h("button", { type: "button", class: "chat-attach-item", text: texto }) as HTMLButtonElement;
    b.addEventListener("click", onClick);
    return b;
  };
  const nota = (texto: string) => h("div", { class: "chat-attach-group", text: texto });

  function escolha() {
    modo = null;
    clear(panel);
    panel.append(nota("O que o Lumen faz por você?"), item("No PC", () => void escolher("pc")), item("Na web", () => void escolher("web")));
    opts.onChange();
  }

  function aplicar(m: Modo, r: Resposta) {
    if (m !== modo) return;
    carregando = false;
    if (r.ok) {
      const v = r.value as Partial<ComputadorConfig & WebConfig>;
      const lista = m === "pc" ? v.apps : v.dominios;
      destino = { ligado: v.ligado === true, lista: Array.isArray(lista) ? lista : [] };
      aviso = "";
      confirmando = false;
    } else {
      aviso = r.error;
    }
    drawDestino();
  }

  async function escolher(m: Modo) {
    modo = m;
    destino = { ligado: false, lista: [] };
    carregando = true;
    confirmando = false;
    aviso = "";
    alvoDigitado = "";
    alvoInput.value = "";
    alvoInput.placeholder = TEXTOS[m].campo;
    alvoInput.setAttribute("aria-label", TEXTOS[m].campo);
    drawDestino();
    aplicar(m, await (m === "pc" ? ComputadorBridge.config() : WebBridge.config()));
  }

  function drawDestino() {
    if (!modo) return;
    const tx = TEXTOS[modo];
    clear(panel);
    panel.append(item("‹ Voltar", escolha), nota(tx.titulo));
    if (carregando) {
      panel.append(nota("Carregando…"));
      opts.onChange();
      return;
    }
    if (aviso) panel.append(h("div", { class: "chat-attach-group", role: "alert", text: aviso }));
    clear(listaBox);
    listaBox.append(nota(tx.lista));
    if (destino.lista.length === 0) listaBox.append(nota(tx.vazia));
    for (const nome of destino.lista) {
      listaBox.append(item(nome, () => {
        alvoDigitado = nome;
        alvoInput.value = nome;
        drawAcao();
      }));
    }
    panel.append(listaBox, alvoInput, tarefaInput, acaoBox);
    drawAcao();
  }

  function drawAcao() {
    if (!modo) return;
    const m = modo;
    const tx = TEXTOS[m];
    clear(acaoBox);
    const sit = situacao(m, destino, alvoDigitado);
    if (sit.tipo === "ligar") {
      if (confirmando) {
        acaoBox.append(
          nota(confirmacao(m)),
          item(t("Yes, turn on"), () => void (m === "pc" ? ComputadorBridge.ligar(true) : WebBridge.ligar(true)).then((r) => aplicar(m, r))),
          item(t("Cancel"), () => { confirmando = false; drawAcao(); }),
        );
      } else {
        acaoBox.append(nota(`"${tx.chave}" está desligada. Nada é feito enquanto ela estiver assim.`), item("Ligar", () => { confirmando = true; drawAcao(); }));
      }
    } else if (sit.tipo === "invalido") {
      acaoBox.append(nota(m === "pc" ? t("Invalid app name.") : t("Invalid domain.")));
    } else if (sit.tipo === "autorizar") {
      acaoBox.append(nota(`${sit.alvo} ainda não está na lista.`), item(tx.autorizar, () => {
        if (m === "pc") {
          const r = comApp(destino.lista, sit.alvo);
          if ("error" in r) { aviso = r.error; drawDestino(); return; }
          void ComputadorBridge.apps(r.apps).then((res) => aplicar(m, res));
        } else {
          const r = comDominio(destino.lista, sit.alvo);
          if ("error" in r) { aviso = r.error; drawDestino(); return; }
          void WebBridge.dominios(r.dominios).then((res) => aplicar(m, res));
        }
      }));
    }
    const msg = sit.tipo === "pronto" ? montarMensagem(m, sit.alvo, tarefaDigitada) : null;
    const fazer = h("button", { type: "button", class: "chat-attach-item fazer-por-mim-fazer", text: "Fazer" }) as HTMLButtonElement;
    fazer.disabled = msg === null;
    fazer.addEventListener("click", () => {
      if (msg === null) return;
      if (opts.ocupado()) {
        aviso = "O Lumen ainda está respondendo. Espere ou use Cancelar.";
        drawDestino();
        return;
      }
      tarefaDigitada = "";
      tarefaInput.value = "";
      close();
      opts.enviar(msg);
    });
    acaoBox.append(fazer);
    opts.onChange();
  }

  alvoInput.addEventListener("input", () => { alvoDigitado = alvoInput.value; drawAcao(); });
  tarefaInput.addEventListener("input", () => { tarefaDigitada = tarefaInput.value; drawAcao(); });
  for (const campo of [alvoInput, tarefaInput]) {
    campo.addEventListener("keydown", (e) => {
      if ((e as KeyboardEvent).key === "Escape") {
        e.preventDefault();
        close();
        opts.onChange();
      }
      e.stopPropagation(); // Enter e Escape não chegam à ilha nem ao chat
    });
  }

  function close() {
    panel.hidden = true;
    button.classList.remove("open");
  }

  button.addEventListener("click", () => {
    if (panel.hidden) {
      panel.hidden = false;
      button.classList.add("open");
      escolha();
    } else {
      close();
      opts.onChange();
    }
  });

  return { button, panel, close };
}
