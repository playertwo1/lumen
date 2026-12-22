// J16 (M6.2): a chave geral "Pode navegar na web", a lista de domínios permitidos e "Quais sites" (só a lista, ou
// todos os sites públicos), mais o diagnóstico do
// Agent Browser (M6.1). A parte pura (validação) e a ponte com os comandos do Rust (src-tauri/src/web/).
// Tudo vem desligado e vazio; o Rust revalida. Sem timer: lê ao abrir a página e depois de cada clique.

import { askT as ask, type AskResult } from "./ask";
import { t } from "../i18n/i18n";
import type { ModoAgente } from "./computador";

/** Em qual navegador o Lumen age: o Edge ou o Chrome do dono (já abertos), o Firefox pela extensão do Lumen
 *  (NW-A.8), ou a janela própria do Lumen. */
export type NavegadorEscolhido =
  | "edge"
  | "chrome"
  | "firefox"
  | "janela_propria";

/** A situação do Firefox que o Rust decide (NW-A.8): `desligado` até o dono clicar em "Conectar ao Firefox". */
export type EstadoFirefox =
  | "desligado"
  | "conectado"
  | "sem_extensao"
  | "sem_permissao"
  | "firefox_fechado";

export interface WebConfig {
  ligado: boolean;
  dominios: string[];
  /** "Todos os sites": qualquer endereço http ou https público vale, a lista vira só restrição opcional. */
  todosSites: boolean;
  /** O navegador escolhido na seção "O seu navegador" (padrão: a janela própria, como antes). */
  navegador: NavegadorEscolhido;
  /** O atalho que fala com o Lumen na web (vazio = desligado, o padrão). */
  atalhoWeb: string[];
  /** Segurar para falar (padrão) ou tocar para começar e parar. */
  modoWeb: ModoAgente;
}

/** O que o Rust devolve sobre o navegador escolhido: os instalados e se a depuração dele está ligada. */
export interface NavegadorEscolha {
  escolhido: NavegadorEscolhido;
  instalados: string[];
  depuracao: boolean;
}

export interface NavegadorView {
  estado: "pronto" | "ausente" | "incompativel" | "falhou";
  versao: string | null;
  /** O navegador do dono está aberto com a porta de depuração. */
  aberto?: boolean;
}

export type WebResult<T> = AskResult<T>;

export const MAX_DOMINIOS = 50;
export const MAX_DOMINIO = 253;

/**
 * O domínio como a lista guarda (o mesmo que o Rust faz em `normalizar_dominio`): servidor em minúsculas,
 * sem esquema, porta nem caminho. `null` para outro esquema, usuário e senha, nome sem ponto (uma sigla
 * como `com` liberaria tudo) e caracteres que um servidor não tem. `localhost` e IP só se o dono digitar.
 */
function hasInvalidDomainChar(s: string): boolean {
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i);
    if (c <= 0x20 || c === 0x7f || c === 0x5c) return true;
  }
  return false;
}

export function dominioDe(raw: string): string | null {
  let v = raw.trim();
  if (!v || v.length > MAX_DOMINIO + 60 || hasInvalidDomainChar(v)) return null;
  if (v.startsWith("*.")) v = v.slice(2);
  const m = /^([a-zA-Z][a-zA-Z0-9+.-]*):\/\/(.*)$/.exec(v);
  if (m && !/^https?$/i.test(m[1])) return null;
  const resto = m ? m[2] : v;
  const autoridade = resto.split(/[/?#]/)[0];
  if (!autoridade || autoridade.includes("@")) return null;
  let host: string;
  if (autoridade.startsWith("[")) {
    const fim = autoridade.indexOf("]");
    if (fim < 0) return null;
    host = autoridade.slice(1, fim);
    if (!/^[0-9a-fA-F:.]+$/.test(host) || !host.includes(":")) return null;
    const depois = autoridade.slice(fim + 1);
    if (depois && !/^:\d{1,5}$/.test(depois)) return null;
    return host.toLowerCase();
  }
  const i = autoridade.lastIndexOf(":");
  if (i >= 0) {
    if (
      !/^\d{1,5}$/.test(autoridade.slice(i + 1)) ||
      Number(autoridade.slice(i + 1)) > 65535
    )
      return null;
    host = autoridade.slice(0, i);
  } else {
    host = autoridade;
  }
  host = host.toLowerCase().replace(/\.$/, "");
  if (!host || host.length > MAX_DOMINIO) return null;
  const rotulos = host.split(".");
  if (
    !rotulos.every(
      (l) =>
        l.length > 0 &&
        l.length <= 63 &&
        /^[a-z0-9-]+$/.test(l) &&
        !l.startsWith("-") &&
        !l.endsWith("-"),
    )
  )
    return null;
  const ultimo = rotulos[rotulos.length - 1];
  const ipv4 = /^\d+\.\d+\.\d+\.\d+$/.test(host);
  // Número disfarçado (2130706433, 0x7f.1, 127.1) nunca vale.
  if ((/^\d+$/.test(ultimo) || /^0x[0-9a-f]+$/.test(ultimo)) && !ipv4)
    return null;
  if (
    ipv4 &&
    !rotulos.every((l) => Number(l) <= 255 && String(Number(l)) === l)
  )
    return null;
  return host === "localhost" || ipv4 || rotulos.length >= 2 ? host : null;
}

/** Acrescenta sem repetir. Devolve a lista nova ou o motivo da recusa. */
export function comDominio(
  dominios: string[],
  raw: string,
): { dominios: string[] } | { error: string } {
  const d = dominioDe(raw);
  if (!d) return { error: t("Invalid domain.") };
  if (dominios.includes(d)) return { dominios };
  if (dominios.length >= MAX_DOMINIOS)
    return { error: t("The domain limit was reached.") };
  return { dominios: [...dominios, d] };
}

export function semDominio(dominios: string[], d: string): string[] {
  return dominios.filter((x) => x !== d);
}

/** A configuração que veio do Rust; um arquivo antigo, sem o campo novo, fica com "Todos os sites" desligado. */
export function configDaWeb(
  v: Partial<WebConfig> | null | undefined,
): WebConfig {
  const dominios = v?.dominios;
  const atalho = v?.atalhoWeb;
  return {
    ligado: v?.ligado === true,
    dominios: Array.isArray(dominios) ? dominios : [],
    todosSites: v?.todosSites === true,
    navegador: navegadorDe(v?.navegador),
    atalhoWeb: Array.isArray(atalho) ? [...atalho] : [],
    modoWeb: v?.modoWeb === "alternar" ? "alternar" : "segurar",
  };
}

/** Um valor que não é um dos três (ou um arquivo antigo, sem o campo) cai na janela própria. */
export function navegadorDe(v: unknown): NavegadorEscolhido {
  return v === "edge" || v === "chrome" || v === "firefox"
    ? v
    : "janela_propria";
}

/** O nome do navegador na tela (são marcas, por isso não passam por `t`). */
export function nomeDoNavegador(n: NavegadorEscolhido): string {
  return n === "edge"
    ? "Edge"
    : n === "chrome"
      ? "Chrome"
      : n === "firefox"
        ? "Firefox"
        : "Lumen";
}

/** A situação da depuração do navegador escolhido (Edge ou Chrome). */
export function textoDaDepuracao(ligada: boolean): string {
  return ligada ? t("Debugging is on") : t("Debugging is off: turn it on once");
}

/** A linha de situação do Firefox (NW-A.8). `desligado` pede o primeiro clique; os demais dizem o que falta. */
export function textoDoFirefox(e: EstadoFirefox): string {
  switch (e) {
    case "conectado":
      return t("Firefox connected");
    case "sem_extensao":
      return t("Lumen's extension is not installed or is off in Firefox");
    case "sem_permissao":
      return t("Sites still need permission in Firefox");
    case "firefox_fechado":
      return t("Firefox is closed");
    default:
      return t("Click Connect to Firefox to start.");
  }
}

/** A linha de situação do Agent Browser em Ajustes. */
export function textoDoNavegador(a: NavegadorView): string {
  switch (a.estado) {
    case "pronto":
      return t("Agent Browser installed (version {version}).", {
        version: a.versao ?? "?",
      });
    case "ausente":
      return t(
        "Agent Browser is not installed. Nothing is tried while it is missing.",
      );
    case "incompativel":
      return t(
        "Agent Browser version {version} is not supported. Nothing is tried.",
        { version: a.versao ?? "?" },
      );
    default:
      return t("Agent Browser did not answer. Nothing is tried.");
  }
}

/** A linha sobre o navegador do dono (Chrome ou Edge aberto com a porta de depuração). */
export function textoDoNavegadorDoDono(aberto: boolean): string {
  return aberto
    ? t("Your browser is open and ready for Lumen.")
    : t(
        "Your browser is not open for Lumen. Click the button below to open it; Lumen only opens it when you click.",
      );
}

/** O comando que o dono roda uma vez (Chrome 136 em diante exige uma pasta de perfil própria para a porta). */
export const COMANDO_DO_NAVEGADOR =
  '"C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe" --remote-debugging-port=9222 --user-data-dir="%LOCALAPPDATA%\\Lumen\\chrome"';

export const WebBridge = {
  config: () => ask<WebConfig>("web_config"),
  /** Só leitura, aceita também da ilha ("Fazer por mim"). */
  estado: () => ask<WebConfig>("web_estado"),
  ligar: (ligado: boolean) => ask<WebConfig>("web_ligar", { ligado }),
  dominios: (dominios: string[]) =>
    ask<WebConfig>("web_dominios", { dominios }),
  /** "Quais sites" (só pelo Hub): `true` liga "Todos os sites" (a página pede a confirmação antes). */
  todosSites: (todos: boolean) => ask<WebConfig>("web_todos_sites", { todos }),
  diagnostico: () => ask<NavegadorView>("web_diagnostico"),
  /** Só pelo clique do dono: abre o Chrome (ou o Edge) com a porta e diz se ela já responde. */
  abrirNavegador: () => ask<boolean>("web_abrir_navegador"),
  /** Em qual navegador o Lumen age (só pelo Hub), e a situação dele. */
  navegador: () => ask<NavegadorEscolha>("web_navegador"),
  /** O atalho da web gravado (só pelo Hub). Lista vazia desliga; o Rust recusa conflito antes de gravar. */
  atalhoDefinir: (atalho: string[]) =>
    ask<WebConfig>("web_atalho_definir", { atalho }),
  modoAtalhoDefinir: (modo: ModoAgente) =>
    ask<WebConfig>("web_modo_atalho_definir", { modo }),
  navegadorDefinir: (navegador: NavegadorEscolhido) =>
    ask<NavegadorEscolha>("web_navegador_definir", { navegador }),
  /** Só pelo clique do dono: abre a página de inspeção (edge:// ou chrome://) no navegador escolhido. */
  abrirInspecao: (navegador: NavegadorEscolhido) =>
    ask<void>("web_abrir_inspecao", { navegador }),
  /** Só pelo clique do dono (NW-A.8): registra o host, liga o canal com o Firefox. Clicar de novo não duplica. */
  firefoxConectar: () => ask<void>("web_firefox_conectar"),
  /** A situação do Firefox, lida ao abrir a página e depois de cada clique (sem timer contínuo). */
  firefoxEstado: () => ask<EstadoFirefox>("web_firefox_estado"),
  /** Só pelo clique do dono: manda a lista à extensão, que abre a página dela para pedir a permissão. */
  firefoxPermitir: () => ask<void>("web_firefox_permitir"),
  /** Só pelo clique do dono (NW-A.9), e o Hub só oferece o botão em `sem_extensao`: abre a página da extensão no Firefox. */
  firefoxInstalar: () => ask<void>("web_firefox_instalar"),
};
