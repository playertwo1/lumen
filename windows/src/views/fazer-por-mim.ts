// "Fazer por mim": o botão ao lado da caixa do chat que leva o dono ao agente de desktop ("No PC") ou ao
// de navegador ("Na web"). Ele só lê a configuração (comandos de estado, aceitos da ilha); ligar a chave e
// autorizar app ou site continuam só no Hub (o painel apenas abre a página certa) e a tarefa vai ao chat
// com o destino explícito. Quem executa continua sendo o cérebro, pelas ferramentas de sempre e pelo
// cartão de aprovação. Sem timer: sincroniza pelos eventos do Rust, ao focar a janela e no botão "Atualizar".

import { clear, disclosureButton, h, setExpanded } from "./dom";
import { preserveFocusAroundRedraw } from "./a11y";
import { alertBanner, fieldErrorSlot, statusBanner } from "../core/live-region";
import { createInlineEditorScope } from "../hub/ui";
import {
  ComputadorBridge,
  nomeDeApp,
  type ComputadorConfig,
} from "../core/computador";
import {
  WebBridge,
  dominioDe,
  dominioNaLista,
  eRedeLocal,
  type WebConfig,
} from "../core/navegacaoweb";
import { Bridge, onEvent } from "../core/bridge";
import { t, tl } from "../i18n/runtime";

export type Modo = "pc" | "web";

export interface Destino {
  ligado: boolean;
  lista: string[];
  /** "Todos os aplicativos" em Controle do PC ou "Todos os sites" em Navegação web. */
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
  if (dominioNaLista(destino.lista, dominio))
    return { tipo: "pronto", alvo: dominio };
  if (eRedeLocal(dominio)) return { tipo: "autorizar", alvo: dominio };
  return destino.todos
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
    const display = t("On any PC app: {task}", { task: limpa });
    return {
      display,
      prompt: `${display} (Se o app não estiver aberto, abra com apps; use ler_tela e agir_na_tela no app que servir. Para pedidos na web, pode abrir e operar o Firefox.)`,
    };
  }
  if (modo === "pc") {
    const display = t("In the {app} app: {task}", { app: alvo, task: limpa });
    return {
      display,
      prompt: `${display} (Se o app não estiver aberto, abra com apps; use ler_tela e agir_na_tela só neste app.)`,
    };
  }
  const display = t("On the site {site}: {task}", { site: alvo, task: limpa });
  return {
    display,
    prompt: `${display} (Use as ferramentas ler_pagina e agir_na_pagina, só neste site.)`,
  };
}

function textos(m: Modo) {
  if (m === "pc") {
    return {
      titulo: t("On the PC"),
      lista: t("Authorized apps"),
      vazia: t("No app authorized yet."),
      campo: t("App (from the list or new; optional with All apps)"),
      autorizar: t("Authorize this app"),
      chave: t("Can control this PC"),
      pagina: "computador",
    } as const;
  }
  return {
    titulo: t("On the web"),
    lista: t("Allowed sites"),
    vazia: t("No site allowed yet."),
    campo: t("Site (from the list or new)"),
    autorizar: t("Authorize this site"),
    chave: t("Can browse the web"),
    pagina: "navegacaoWeb",
  } as const;
}

type Resposta =
  | { ok: true; value: ComputadorConfig | WebConfig }
  | { ok: false; error: string };

export interface FazerPorMim {
  button: HTMLButtonElement;
  panel: HTMLElement;
  close(restoreFocus?: boolean): void;
  readonly isOpen: boolean;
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
      title: tl(
        "Ask Lumen to do a task on your PC or on the web. Each step waits for your click on the card.",
      ),
    },
    children: [h("span", { text: "✦" }), h("span", { text: tl("Do for me") })],
  });

  let modo: Modo | null = null;
  let destino: Destino = { ligado: false, lista: [] };
  let carregando = false;
  let aviso = "";
  let alvoDigitado = "";
  let tarefaDigitada = "";
  let listenSeq = 0;
  let unlisteners: Array<() => void> = [];
  let focusListening = false;

  const alvoInput = h("input", {
    type: "text",
    class: "chat-attach-search",
    spellcheck: "false",
  }) as HTMLInputElement;
  const tarefaInput = h("input", {
    type: "text",
    class: "chat-attach-search",
    placeholder: tl("What should Lumen do?"),
    "aria-label": tl("What should Lumen do?"),
    spellcheck: "false",
  }) as HTMLInputElement;
  const listaBox = h("div", { class: "fazer-por-mim-lista" });
  const acaoBox = h("div", { class: "fazer-por-mim-acao" });
  const alvoError = fieldErrorSlot({
    class: "chat-attach-group",
    hideWhenEmpty: true,
    politeness: "assertive",
    idPrefix: "fazer-por-mim-err",
  });
  const panelScope = createInlineEditorScope();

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

  const onFocus = () => {
    if (panel.hidden || !modo) return;
    void reler(modo);
  };

  const safeOff = (off: () => void) => {
    try {
      const res: unknown = off();
      if (res && typeof (res as PromiseLike<unknown>).then === "function") {
        void (res as Promise<unknown>).catch(() => {});
      }
    } catch {
      // ignore in environments without Tauri event internals
    }
  };

  function stopSync() {
    listenSeq += 1;
    if (focusListening) {
      focusListening = false;
      window.removeEventListener?.("focus", onFocus);
    }
    for (const off of unlisteners) safeOff(off);
    unlisteners = [];
  }

  function startSync() {
    stopSync();
    const seq = listenSeq;
    if (
      typeof window !== "undefined" &&
      typeof window.addEventListener === "function"
    ) {
      window.addEventListener("focus", onFocus);
      focusListening = true;
    }
    const sub = <T extends ComputadorConfig | WebConfig>(
      eventName: string,
      targetMode: Modo,
    ) => {
      void onEvent<T>(eventName, (payload) => {
        if (seq !== listenSeq || panel.hidden || modo !== targetMode) return;
        if (payload && typeof payload === "object") {
          aplicar(targetMode, { ok: true, value: payload });
        } else {
          void reler(targetMode);
        }
      })
        .then((off) => {
          if (seq !== listenSeq || panel.hidden) {
            safeOff(off);
          } else {
            unlisteners.push(off);
          }
        })
        .catch(() => {});
    };
    sub<WebConfig>("web-config-changed", "web");
    sub<ComputadorConfig>("computador-config-changed", "pc");
  }

  function escolha() {
    modo = null;
    clear(panel);
    panel.append(
      nota(t("What should Lumen do for you?")),
      item(t("On the PC"), () => void escolher("pc")),
      item(t("On the web"), () => void escolher("web")),
    );
    opts.onChange();
  }

  function aplicar(m: Modo, r: Resposta) {
    if (m !== modo || panel.hidden) return;
    carregando = false;
    if (r.ok) {
      const v = r.value as Partial<ComputadorConfig & WebConfig>;
      const lista = m === "pc" ? v.apps : v.dominios;
      destino = {
        ligado: v.ligado === true,
        lista: Array.isArray(lista) ? lista : [],
        todos: m === "pc" ? v.todosApps === true : v.todosSites === true,
      };
      aviso = "";
    } else {
      aviso = r.error;
    }
    preserveFocusAroundRedraw(panel, drawDestino);
  }

  async function escolher(m: Modo) {
    modo = m;
    destino = { ligado: false, lista: [] };
    carregando = true;
    aviso = "";
    alvoDigitado = "";
    alvoInput.value = "";
    const tx = textos(m);
    alvoInput.placeholder = tx.campo;
    alvoInput.setAttribute("aria-label", tx.campo);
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
    const tx = textos(m);
    alvoInput.placeholder = tx.campo;
    alvoInput.setAttribute("aria-label", tx.campo);
    const tarefaPlaceholder = t("What should Lumen do?");
    tarefaInput.placeholder = tarefaPlaceholder;
    tarefaInput.setAttribute("aria-label", tarefaPlaceholder);
    clear(panel);
    const atualizar = item(t("Refresh"), () => {
      carregando = true;
      drawDestino();
      void reler(m);
    });
    atualizar.classList.add("fazer-por-mim-atualizar");
    panel.append(item(`‹ ${t("Back")}`, escolha), nota(tx.titulo), atualizar);
    if (carregando) {
      panel.append(
        statusBanner({
          class: "chat-attach-group",
          text: t("Loading…"),
          dedupeKey: `fazer-por-mim:loading:${m}`,
        }),
      );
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
    const tx = textos(m);
    clear(acaoBox);
    const sit = situacao(m, destino, alvoDigitado);
    const abrirHub = () => void Bridge.openSettingsWindow(tx.pagina);
    if (sit.tipo === "ligar") {
      acaoBox.append(
        nota(
          t('"{toggle}" is off. Turn it on in the Hub and come back here.', {
            toggle: tx.chave,
          }),
        ),
        item(t("Turn on"), abrirHub),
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
      alvoError.show(
        m === "pc" ? t("Invalid app name.") : t("Invalid domain."),
        {
          controls: [alvoInput],
          clearOnInput: true,
        },
      );
      acaoBox.append(alvoError.el);
    } else if (sit.tipo === "autorizar") {
      alvoError.clear();
      acaoBox.append(
        nota(t("{target} is not on the list yet.", { target: sit.alvo })),
        item(tx.autorizar, abrirHub),
        nota(
          t("Add {target} to the list and come back here.", {
            target: sit.alvo,
          }),
        ),
      );
    } else if (
      m === "web" &&
      sit.tipo === "pronto" &&
      destino.todos &&
      !dominioNaLista(destino.lista, sit.alvo)
    ) {
      acaoBox.append(nota(t("Allowed via All sites")));
    }
    if (sit.tipo !== "invalido") {
      alvoError.clear();
    }
    const msg =
      sit.tipo === "pronto"
        ? montarMensagem(m, sit.alvo, tarefaDigitada)
        : null;
    const fazer = h("button", {
      type: "button",
      class: "chat-attach-item fazer-por-mim-fazer",
      text: t("Do it"),
    }) as HTMLButtonElement;
    fazer.disabled = msg === null;
    fazer.addEventListener("click", () => {
      if (msg === null) return;
      if (opts.ocupado()) {
        aviso = t("Lumen is still answering. Wait or use Cancel.");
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
        close(true);
        opts.onChange();
      }
      e.stopPropagation(); // Enter e Escape não chegam à ilha nem ao chat
    });
  }

  function close(restoreFocus = false) {
    stopSync();
    alvoError.clear();
    panelScope.close(false);
    if (panel.hidden) return;
    setExpanded(button, false, {
      controls: panel,
      activeClass: "open",
      syncTarget: "hidden",
    });
    if (restoreFocus) button.focus();
  }

  button.addEventListener("click", () => {
    if (panel.hidden) {
      setExpanded(button, true, {
        controls: panel,
        activeClass: "open",
        syncTarget: "hidden",
      });
      startSync();
      escolha();
      panelScope.open({
        container: panel,
        trigger: button,
        autoFocus: false,
        onEscape: () => {
          close(true);
          opts.onChange();
        },
      });
    } else {
      close();
      opts.onChange();
    }
  });

  return {
    button,
    panel,
    close,
    get isOpen() {
      return !panel.hidden;
    },
  };
}
