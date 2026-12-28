// J16 (M6.2): a chave geral "Pode navegar na web", a lista de domínios permitidos e "Quais sites" (só a lista, ou
// todos os sites públicos), mais o diagnóstico do
// Agent Browser (M6.1). A parte pura (validação) e a ponte com os comandos do Rust (src-tauri/src/web/).
// Tudo vem desligado e vazio; o Rust revalida. Sem timer: lê ao abrir a página e depois de cada clique.

import { askT as ask, type AskResult } from "./ask";
import { t } from "../i18n/runtime";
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

export interface WebRadarConfig {
  bloqueios: string[];
  ignorar: string[];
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
    // Igual ao Rust (so_ascii_visivel): só ASCII visível, sem barra invertida.
    if (c <= 0x20 || c >= 0x7f || c === 0x5c) return true;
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
    // IPv6 inválido entre colchetes é recusado, como o Ipv6Addr do Rust (analisar_url).
    if (
      !/^[0-9a-fA-F:.]+$/.test(host) ||
      !host.includes(":") ||
      !parseIpv6(host)
    )
      return null;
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

function parseIpv4(host: string): [number, number, number, number] | null {
  if (!/^\d+\.\d+\.\d+\.\d+$/.test(host)) return null;
  const parts = host.split(".");
  const nums = parts.map((p) => Number(p));
  if (nums.some((n, i) => n > 255 || String(n) !== parts[i])) return null;
  return [nums[0], nums[1], nums[2], nums[3]];
}

function ipv4Privado([a, b, c, d]: [number, number, number, number]): boolean {
  return (
    a === 10 ||
    (a === 172 && b >= 16 && b <= 31) ||
    (a === 192 && b === 168) ||
    a === 127 ||
    (a === 169 && b === 254) ||
    a === 0 ||
    (a === 255 && b === 255 && c === 255 && d === 255) ||
    (a === 192 && b === 0 && c === 2) ||
    (a === 198 && b === 51 && c === 100) ||
    (a === 203 && b === 0 && c === 113) ||
    (a >= 224 && a <= 239) ||
    (a === 100 && b >= 64 && b <= 127)
  );
}

function parseIpv6(host: string): number[] | null {
  if (!host.includes(":")) return null;
  const lower = host.toLowerCase();
  const halves = lower.split("::");
  if (halves.length > 2) return null;

  const parseSide = (side: string, allowIpv4Tail: boolean): number[] | null => {
    if (!side) return [];
    const tokens = side.split(":");
    const out: number[] = [];
    for (let i = 0; i < tokens.length; i++) {
      const tok = tokens[i];
      if (allowIpv4Tail && i === tokens.length - 1 && tok.includes(".")) {
        const v4 = parseIpv4(tok);
        if (!v4) return null;
        out.push((v4[0] << 8) | v4[1], (v4[2] << 8) | v4[3]);
      } else {
        if (!/^[0-9a-f]{1,4}$/.test(tok)) return null;
        out.push(Number.parseInt(tok, 16));
      }
    }
    return out;
  };

  if (halves.length === 1) {
    const segs = parseSide(halves[0], true);
    return segs && segs.length === 8 ? segs : null;
  }
  const left = parseSide(halves[0], false);
  const right = parseSide(halves[1], true);
  if (!left || !right) return null;
  const missing = 8 - left.length - right.length;
  if (missing < 1) return null;
  return [...left, ...new Array<number>(missing).fill(0), ...right];
}

function eIp(host: string): boolean {
  return parseIpv4(host) !== null || parseIpv6(host) !== null;
}

/**
 * Espelha `e_rede_local` de `src-tauri/src/web/autorizacao.rs`:
 * `localhost`, endereços do próprio computador, da rede local e nomes locais.
 */
export function eRedeLocal(host: string): boolean {
  const h = host.toLowerCase();
  if (
    h === "localhost" ||
    h.endsWith(".localhost") ||
    h.endsWith(".local") ||
    h.endsWith(".internal") ||
    h.endsWith(".lan") ||
    h.endsWith(".home.arpa")
  ) {
    return true;
  }
  const v4 = parseIpv4(h);
  if (v4) return ipv4Privado(v4);
  const v6 = parseIpv6(h);
  if (!v6) return false;
  // IPv4-mapped IPv6 (::ffff:a.b.c.d)
  if (
    v6[0] === 0 &&
    v6[1] === 0 &&
    v6[2] === 0 &&
    v6[3] === 0 &&
    v6[4] === 0 &&
    v6[5] === 0xffff
  ) {
    return ipv4Privado([
      (v6[6] >> 8) & 0xff,
      v6[6] & 0xff,
      (v6[7] >> 8) & 0xff,
      v6[7] & 0xff,
    ]);
  }
  const isLoopback =
    v6[0] === 0 &&
    v6[1] === 0 &&
    v6[2] === 0 &&
    v6[3] === 0 &&
    v6[4] === 0 &&
    v6[5] === 0 &&
    v6[6] === 0 &&
    v6[7] === 1;
  const isUnspecified = v6.every((s) => s === 0);
  const isMulticast = (v6[0] & 0xff00) === 0xff00;
  const isUniqueLocal = (v6[0] & 0xfe00) === 0xfc00;
  const isLinkLocal = (v6[0] & 0xffc0) === 0xfe80;
  return (
    isLoopback || isUnspecified || isMulticast || isUniqueLocal || isLinkLocal
  );
}

/**
 * Espelha `Config::na_lista` de `src-tauri/src/web/autorizacao.rs`:
 * domínio igual ou subdomínio de um domínio listado (IPs só casam exatamente).
 */
export function dominioNaLista(lista: string[], host: string): boolean {
  const h = host.toLowerCase();
  const hostIsIp = eIp(h);
  return lista.some((entry) => {
    const d = entry.toLowerCase();
    return h === d || (!hostIsIp && !eIp(d) && h.endsWith(`.${d}`));
  });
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

/** Separa linhas não vazias, tirando espaços nas pontas e repetições, na ordem digitada. */
export function parseRadarLines(raw: string): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  for (const line of raw.split(/\r?\n/)) {
    const clean = line.trim();
    if (!clean || seen.has(clean)) continue;
    seen.add(clean);
    out.push(clean);
  }
  return out;
}

export function formatRadarLines(items: readonly string[]): string {
  return items.join("\n");
}

export function radarConfigDe(
  v: Partial<WebRadarConfig> | null | undefined,
): WebRadarConfig {
  return {
    bloqueios: Array.isArray(v?.bloqueios)
      ? v.bloqueios.filter((x): x is string => typeof x === "string")
      : [],
    ignorar: Array.isArray(v?.ignorar)
      ? v.ignorar.filter((x): x is string => typeof x === "string")
      : [],
  };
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
  /** Configuração da seção Radar (só pelo Hub): sites nunca abertos e trechos ignorados na comparação. */
  radarConfig: () => ask<WebRadarConfig>("web_radar_config"),
  radarConfigSalvar: (bloqueios: string[], ignorar: string[]) =>
    ask<WebRadarConfig>("web_radar_config_salvar", { bloqueios, ignorar }),
};
