// "Fazer por mim": o botão ao lado da caixa do chat que leva o dono ao agente de desktop ("No PC") ou ao
// de navegador ("Na web"). Ele só lê a configuração (comandos de estado, aceitos da ilha); ligar a chave e
// autorizar app ou site continuam só no Hub (o painel apenas abre a página certa) e a tarefa vai ao chat
// com o destino explícito. Quem executa continua sendo o cérebro, pelas ferramentas de sempre e pelo
// cartão de aprovação. Sem timer: lê ao escolher "No PC" ou "Na web" e no botão "Atualizar".

import { clear, disclosureButton, h, setExpanded } from "./dom";
import { alertBanner } from "../core/live-region";
import {
  ComputadorBridge,
  nomeDeApp,
  type ComputadorConfig,
} from "../core/computador";
import { WebBridge, dominioDe, type WebConfig } from "../core/navegacaoweb";
import { Bridge } from "../core/bridge";

export type Modo = "pc" | "web";

export interface Destino {
  ligado: boolean;
  lista: string[];
  /** "Todos os aplicativos" ligado em Controle do PC: o app pode ficar em branco ou fora da lista. */
  todos?: boolean;
}

/** O destino quando o dono liberou todos os aplicativos e não escolheu um. */
export const QUALQUER_APP = "*";

export type Situacao =
  | { tipo: "ligar" }
  | { tipo: "sem-destino" }
  | { tipo: "invalido" }
  | { tipo: "autorizar"; alvo: string }
  | { tipo: "pronto"; alvo: string };

/** O que falta para o destino digitado valer: ligar a chave, autorizar o app ou site, ou nada. */
export function situacao(
  modo: Modo,
  destino: Destino,
  digitado: string,
): Situacao {
  if (!destino.ligado) return { tipo: "ligar" };
  if (modo === "pc" && destino.todos && !digitado.trim())
    return { tipo: "pronto", alvo: QUALQUER_APP };
  if (!digitado.trim()) return { tipo: "sem-destino" };
  if (modo === "pc") {
    const nome = nomeDeApp(digitado);
    if (!nome) return { tipo: "invalido" };
    const na = destino.lista.find(
      (a) => a.toLowerCase() === nome.toLowerCase(),
    );
    if (na) return { tipo: "pronto", alvo: na };
    return destino.todos
      ? { tipo: "pronto", alvo: nome }
      : { tipo: "autorizar", alvo: nome };
  }
  const dominio = dominioDe(digitado);
  if (!dominio) return { tipo: "invalido" };
  return destino.lista.includes(dominio)
    ? { tipo: "pronto", alvo: dominio }
    : { tipo: "autorizar", alvo: dominio };
}

export interface MensagemFazerPorMim {
  display: string;
  prompt: string;
}

/** A mensagem que vai ao chat: texto limpo para o balão e prompt com a ferramenta certa para o cérebro. `null` sem tarefa. */
export function montarMensagem(
  modo: Modo,
  alvo: string,
  tarefa: string,
): MensagemFazerPorMim | null {
  const limpa = tarefa.replace(/\s+/g, " ").trim();
  if (!limpa || !alvo) return null;
  if (modo === "pc" && alvo === QUALQUER_APP) {
    const display = `Em qualquer app do PC: ${limpa}`;
    return {
      display,
      prompt: `${display} (Se o app não estiver aberto, abra com apps; use ler_tela e agir_na_tela no app que servir. Para pedidos na web, pode abrir e operar o Firefox.)`,
    };
  }
  if (modo === "pc") {
    const display = `No app ${alvo}: ${limpa}`;
    return {
      display,
      prompt: `${display} (Se o app não estiver aberto, abra com apps; use ler_tela e agir_na_tela só neste app.)`,
    };
  }
  const display = `No site ${alvo}: ${limpa}`;
  return {
    display,
    prompt: `${display} (Use as ferramentas ler_pagina e agir_na_pagina, só neste site.)`,
  };
}

const TEXTOS = {
  pc: {
    titulo: "No PC",
    lista: "Apps autorizados",
    vazia: "Nenhum app autorizado ainda.",
    campo: "App (da lista ou novo; opcional com Todos os aplicativos)",
    autorizar: "Autorizar este app",
    chave: "Pode controlar este PC",
    pagina: "computador",
  },
  web: {
    titulo: "Na web",
    lista: "Sites permitidos",
    vazia: "Nenhum site permitido ainda.",
    campo: "Site (da lista ou novo)",
    autorizar: "Autorizar este site",
    chave: "Pode navegar na web",
    pagina: "navegacaoWeb",
  },
} as const;

type Resposta =
  | { ok: true; value: ComputadorConfig | WebConfig }
  | { ok: false; error: string };

export interface FazerPorMim {
  button: HTMLButtonElement;
  panel: HTMLElement;
  close(): void;
}

export interface FazerPorMimOpts {
  onChange(): void;
  /** Manda a mensagem ao chat, pelo mesmo caminho de quando o dono digita. */
  enviar(texto: MensagemFazerPorMim): void;
  /** O chat está respondendo (ou executando): a tarefa nova espera. */
  ocupado(): boolean;
}

export function fazerPorMim(opts: FazerPorMimOpts): FazerPorMim {
  const panel = h("div", { class: "chat-attach-menu fazer-por-mim-panel" });
  const button = disclosureButton({
    expanded: false,
    controls: panel,
    controlsIdPrefix: "fazer-por-mim-panel",
    activeClass: "open",
    syncTarget: "hidden",
    attrs: {
      class: "mail-toggle fazer-por-mim-btn",
      title:
        "Pedir ao Lumen para fazer uma tarefa no PC ou na web. Cada passo espera o seu clique no cartão.",
    },
    children: [h("span", { text: "✦" }), h("span", { text: "Fazer por mim" })],
  });

  let modo: Modo | null = null;
  let destino: Destino = { ligado: false, lista: [] };
  let carregando = false;
  let aviso = "";
  let alvoDigitado = "";
  let tarefaDigitada = "";

  const alvoInput = h("input", {
    type: "text",
    class: "chat-attach-search",
    spellcheck: "false",
  }) as HTMLInputElement;
  const tarefaInput = h("input", {
    type: "text",
    class: "chat-attach-search",
    placeholder: "O que fazer?",
    "aria-label": "O que fazer?",
    spellcheck: "false",
  }) as HTMLInputElement;
  const listaBox = h("div", { class: "fazer-por-mim-lista" });
  const acaoBox = h("div", { class: "fazer-por-mim-acao" });

  const item = (texto: string, onClick: () => void) => {
    const b = h("button", {
      type: "button",
      class: "chat-attach-item",
      text: texto,
    }) as HTMLButtonElement;
    b.addEventListener("click", onClick);
    return b;
  };
  const nota = (texto: string) =>
    h("div", { class: "chat-attach-group", text: texto });

  function escolha() {
    modo = null;
    clear(panel);
    panel.append(
      nota("O que o Lumen faz por você?"),
      item("No PC", () => void escolher("pc")),
      item("Na web", () => void escolher("web")),
    );
    opts.onChange();
  }

  function aplicar(m: Modo, r: Resposta) {
    if (m !== modo) return;
    carregando = false;
    if (r.ok) {
      const v = r.value as Partial<ComputadorConfig & WebConfig>;
      const lista = m === "pc" ? v.apps : v.dominios;
      destino = {
        ligado: v.ligado === true,
        lista: Array.isArray(lista) ? lista : [],
        todos: m === "pc" && v.todosApps === true,
      };
      aviso = "";
    } else {
      aviso = r.error;
    }
    drawDestino();
  }

  async function escolher(m: Modo) {
    modo = m;
    destino = { ligado: false, lista: [] };
    carregando = true;
    aviso = "";
    alvoDigitado = "";
    alvoInput.value = "";
    alvoInput.placeholder = TEXTOS[m].campo;
    alvoInput.setAttribute("aria-label", TEXTOS[m].campo);
    drawDestino();
    await reler(m);
  }

  async function reler(m: Modo) {
    aplicar(
      m,
      await (m === "pc" ? ComputadorBridge.estado() : WebBridge.estado()),
    );
  }

  function drawDestino() {
    if (!modo) return;
    const m = modo;
    const tx = TEXTOS[m];
    clear(panel);
    const atualizar = item("Atualizar", () => {
      carregando = true;
      drawDestino();
      void reler(m);
    });
    atualizar.classList.add("fazer-por-mim-atualizar");
    panel.append(item("‹ Voltar", escolha), nota(tx.titulo), atualizar);
    if (carregando) {
      panel.append(nota("Carregando…"));
      opts.onChange();
      return;
    }
    if (aviso)
      panel.append(
        alertBanner({
          class: "chat-attach-group",
          text: aviso,
          dedupeKey: `fazer-por-mim:aviso:${m}`,
        }),
      );
    clear(listaBox);
    listaBox.append(nota(tx.lista));
    if (destino.lista.length === 0) listaBox.append(nota(tx.vazia));
    for (const nome of destino.lista) {
      listaBox.append(
        item(nome, () => {
          alvoDigitado = nome;
          alvoInput.value = nome;
          drawAcao();
        }),
      );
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
    const abrirHub = () => void Bridge.openSettingsWindow(tx.pagina);
    if (sit.tipo === "ligar") {
      acaoBox.append(
        nota(`"${tx.chave}" está desligada. Ligue no Hub e volte aqui.`),
        item("Ligar", abrirHub),
      );
    } else if (
      sit.tipo === "sem-destino" &&
      m === "pc" &&
      destino.lista.length === 0
    ) {
      acaoBox.append(
        nota("O Lumen recusa tudo até você liberar os aplicativos."),
        item("Liberar aplicativos no Hub", abrirHub),
      );
    } else if (sit.tipo === "invalido") {
      acaoBox.append(
        nota(m === "pc" ? "Nome de app inválido." : "Domínio inválido."),
      );
    } else if (sit.tipo === "autorizar") {
      acaoBox.append(
        nota(`${sit.alvo} ainda não está na lista.`),
        item(tx.autorizar, abrirHub),
        nota(`Adicione ${sit.alvo} na lista e volte aqui.`),
      );
    }
    const msg =
      sit.tipo === "pronto"
        ? montarMensagem(m, sit.alvo, tarefaDigitada)
        : null;
    const fazer = h("button", {
      type: "button",
      class: "chat-attach-item fazer-por-mim-fazer",
      text: "Fazer",
    }) as HTMLButtonElement;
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

  alvoInput.addEventListener("input", () => {
    alvoDigitado = alvoInput.value;
    drawAcao();
  });
  tarefaInput.addEventListener("input", () => {
    tarefaDigitada = tarefaInput.value;
    drawAcao();
  });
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
    setExpanded(button, false, {
      controls: panel,
      activeClass: "open",
      syncTarget: "hidden",
    });
  }

  button.addEventListener("click", () => {
    if (panel.hidden) {
      setExpanded(button, true, {
        controls: panel,
        activeClass: "open",
        syncTarget: "hidden",
      });
      escolha();
    } else {
      close();
      opts.onChange();
    }
  });

  return { button, panel, close };
}
