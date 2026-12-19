// Contas dos agentes (AP05d): a parte pura da seção "Contas dos agentes" do Hub. Quem lê a cota, escolhe
// a conta, guarda a fixada e guarda o que o dono autorizou em cada conta é o Rust
// (src-tauri/src/proativo/escolha_hub.rs). Aqui só se rotula a tela e se diz qual pedido cada controle
// manda. Cota desconhecida nunca aparece como cheia nem como zero: `livre: null` vira "cota desconhecida".
// Custo `null` vira "custo desconhecido". Sem timer: lê quando a página abre e depois de cada troca.

import { ask } from "./ask";
import { t } from "../i18n/i18n";

export type JanelaConta = "cinco_horas" | "semanal";

export interface JanelaContaView {
  janela: JanelaConta;
  /** % livre confirmado nesta janela; `null` quando a janela não é confiável. */
  livre: number | null;
}

export interface ContaAgenteView {
  id: string;
  /** Saldo confirmado (a janela mais apertada); `null` é cota desconhecida. */
  livre: number | null;
  janelas: JanelaContaView[];
  fixada: boolean;
  /** Custo que o OpenUsage informa; `null` é custo desconhecido (o núcleo trata como o mais caro). */
  custo: number | null;
  /** O dono liga a conta no pró-ativo. Padrão: desligada. */
  autorizada: boolean;
  /** O que a conta pode atender. Sem nenhuma marcada, a conta não é escolhida. */
  capacidades: string[];
  /** O dono deixou a conta receber conteúdo privado. Padrão: não. */
  contextoPessoal: boolean;
  /** Configurada, mas fora da leitura atual: guardada, sem uso e sem escolha. */
  sumida: boolean;
}

export interface EscolhaAgenteView {
  /** A conta que o núcleo escolheria agora; `null` quando não escolhe. */
  conta: string | null;
  /** O motivo, em português, do núcleo. */
  motivo: string;
}

export interface AgenteContasView {
  /** A chave do roteador: `claude`, `codex`, `antigravity` ou `grok`. */
  agente: string;
  /** A conta fixada pelo dono; `null` é automático. */
  fixada: string | null;
  contas: ContaAgenteView[];
  escolha: EscolhaAgenteView;
}

export interface VisaoContas {
  estado: "ok" | "ausente" | "indisponivel";
  /** As capacidades que o dono pode autorizar (as que o núcleo conhece). */
  capacidades: string[];
  agentes: AgenteContasView[];
}

/** O que o dono autorizou numa conta. Vai inteiro ao Rust, para gravar exatamente o que a tela mostra. */
export interface PedidoConfigurar {
  agente: string;
  conta: string;
  autorizada: boolean;
  capacidades: string[];
  contextoPessoal: boolean;
}

/** A reserva base que vale agora, o padrão do núcleo e o máximo aceito (em % da janela). */
export interface ReservaVisao {
  base: number;
  padrao: number;
  maxima: number;
}

/** Perfil de carga aceito por `proativo_conta_sugerida`: `curto` (5 h) ou `longo` (semana). */
export type PerfilSugestao = "curto" | "longo";

/** A conta sugerida pelo núcleo para um agente e perfil, com o motivo. */
export interface SugestaoContaVisao {
  conta: string | null;
  motivo: string;
}

export const ContasBridge = {
  visao: () => ask<VisaoContas>("proativo_escolha"),
  fixar: (agente: string, conta: string | null) =>
    ask<VisaoContas>("proativo_escolha_fixar", { pedido: { agente, conta } }),
  configurar: (pedido: PedidoConfigurar) =>
    ask<VisaoContas>("proativo_escolha_configurar", { pedido }),
  reserva: () => ask<ReservaVisao>("proativo_reserva"),
  definirReserva: (base: number) =>
    ask<ReservaVisao>("proativo_reserva_definir", { pedido: { base } }),
  sugerida: (provedor: string, perfil: PerfilSugestao) =>
    ask<SugestaoContaVisao>("proativo_conta_sugerida", {
      pedido: { provedor, perfil },
    }),
};

const ESTADOS = new Set(["ok", "ausente", "indisponivel"]);
const JANELAS = new Set<string>(["cinco_horas", "semanal"]);

function livreValido(v: unknown): v is number | null {
  return v === null || (typeof v === "number" && Number.isFinite(v));
}

function listaDeTextos(v: unknown): v is string[] {
  return Array.isArray(v) && v.every((x) => typeof x === "string");
}

function contaValida(c: unknown): c is ContaAgenteView {
  if (c === null || typeof c !== "object") return false;
  const o = c as ContaAgenteView;
  return (
    typeof o.id === "string" &&
    livreValido(o.livre) &&
    typeof o.fixada === "boolean" &&
    livreValido(o.custo) &&
    typeof o.autorizada === "boolean" &&
    listaDeTextos(o.capacidades) &&
    typeof o.contextoPessoal === "boolean" &&
    typeof o.sumida === "boolean" &&
    Array.isArray(o.janelas) &&
    o.janelas.every(
      (j) =>
        j !== null &&
        typeof j === "object" &&
        JANELAS.has((j as JanelaContaView).janela) &&
        livreValido((j as JanelaContaView).livre),
    )
  );
}

function agenteValido(a: unknown): a is AgenteContasView {
  if (a === null || typeof a !== "object") return false;
  const o = a as AgenteContasView;
  return (
    typeof o.agente === "string" &&
    (o.fixada === null || typeof o.fixada === "string") &&
    Array.isArray(o.contas) &&
    o.contas.every(contaValida) &&
    o.escolha !== null &&
    typeof o.escolha === "object" &&
    (o.escolha.conta === null || typeof o.escolha.conta === "string") &&
    typeof o.escolha.motivo === "string"
  );
}

/** Aceita a visão só no formato que o Rust manda; a resposta de outras pontes não passa. */
export function visaoContasValida(value: unknown): value is VisaoContas {
  if (value === null || typeof value !== "object") return false;
  const v = value as VisaoContas;
  return (
    typeof v.estado === "string" &&
    ESTADOS.has(v.estado) &&
    listaDeTextos(v.capacidades) &&
    Array.isArray(v.agentes) &&
    v.agentes.every(agenteValido)
  );
}

/** Aceita a reserva só no formato que o Rust manda (0..100). */
export function visaoReservaValida(value: unknown): value is ReservaVisao {
  if (value === null || typeof value !== "object") return false;
  const r = value as ReservaVisao;
  return (
    typeof r.base === "number" &&
    Number.isInteger(r.base) &&
    r.base >= 0 &&
    typeof r.padrao === "number" &&
    Number.isInteger(r.padrao) &&
    typeof r.maxima === "number" &&
    Number.isInteger(r.maxima) &&
    r.maxima > 0 &&
    r.base <= r.maxima
  );
}

/** Frase que explica a reserva base atual para pedidos diretos. */
export function reservaTexto(reserva: ReservaVisao): string {
  if (reserva.base === 0) {
    return t(
      "Direct-request reserve: 0% (nothing is held back for your direct requests; default {def}%).",
      { def: String(reserva.padrao) },
    );
  }
  return t(
    "Direct-request reserve: {pct}% of each window is held back for your own requests (default {def}%).",
    { pct: String(reserva.base), def: String(reserva.padrao) },
  );
}

/** "62 % livre", ou "cota desconhecida" quando não há leitura confiável. Nunca 0 % no lugar disso. */
export function livreLabel(livre: number | null): string {
  return livre === null
    ? t("Quota unknown")
    : t("{pct} % free", { pct: String(livre) });
}

/** "Custo: 3", ou "Custo desconhecido" quando o OpenUsage não informa. */
export function custoLabel(custo: number | null): string {
  return custo === null
    ? t("Cost unknown")
    : t("Cost: {cost}", { cost: String(custo) });
}

/** O nome de uma capacidade para a tela. `texto` é "Texto"; as outras aparecem como vieram. */
export function capacidadeLabel(capacidade: string): string {
  return capacidade === "texto" ? t("Text") : capacidade;
}

/** O rótulo de uma janela: "5 horas" ou "Semana". */
export function janelaLabel(janela: JanelaConta): string {
  return janela === "cinco_horas" ? t("5 hours") : t("Week");
}

/** O valor do seletor para uma fixada: vazio é automático. */
export function valorSeletor(fixada: string | null): string {
  return fixada ?? "";
}

/**
 * As opções do seletor: "Automático" e cada conta com o saldo. Uma conta configurada que sumiu da leitura
 * só aparece se for a fixada, marcada, para o dono ver que a fila aguarda por ela.
 */
export function opcoesDoSeletor(a: AgenteContasView): [string, string][] {
  const opcoes: [string, string][] = [["", t("Automatic")]];
  for (const c of a.contas) {
    if (c.sumida && c.id !== a.fixada) continue;
    opcoes.push([
      c.id,
      c.sumida
        ? `${c.id} · ${t("not in the latest reading")}`
        : `${c.id} · ${livreLabel(c.livre)}`,
    ]);
  }
  if (a.fixada !== null && !a.contas.some((c) => c.id === a.fixada)) {
    opcoes.push([a.fixada, `${a.fixada} · ${t("not in the latest reading")}`]);
  }
  return opcoes;
}

/** O pedido que um valor do seletor manda: "" é automático (conta nula). */
export function pedidoDeFixar(
  agente: string,
  valor: string,
): { agente: string; conta: string | null } {
  return { agente, conta: valor === "" ? null : valor };
}

/**
 * O pedido de configurar que um controle manda: a conta inteira com só o campo trocado. O que não foi
 * trocado segue o que a tela mostra, então o Rust grava o estado visto.
 */
export function pedidoDeConfigurar(
  a: AgenteContasView,
  c: ContaAgenteView,
  mudanca: Partial<
    Pick<PedidoConfigurar, "autorizada" | "capacidades" | "contextoPessoal">
  >,
): PedidoConfigurar {
  return {
    agente: a.agente,
    conta: c.id,
    autorizada: mudanca.autorizada ?? c.autorizada,
    capacidades: mudanca.capacidades ?? [...c.capacidades],
    contextoPessoal: mudanca.contextoPessoal ?? c.contextoPessoal,
  };
}

/** As capacidades depois de ligar ou desligar uma, na ordem das conhecidas. */
export function capacidadesAlternada(
  atuais: string[],
  capacidade: string,
  ligada: boolean,
  conhecidas: string[],
): string[] {
  return conhecidas.filter((k) =>
    k === capacidade ? ligada : atuais.includes(k),
  );
}

/** Uma linha: a conta fixada, ou que o automático escolhe pela margem. */
export function fixadaTexto(a: AgenteContasView): string {
  return a.fixada === null
    ? t(
        "Automatic: Lumen picks, among the accounts with margin, the one that renews first.",
      )
    : t("Pinned: {account}. It does not change on its own.", {
        account: a.fixada,
      });
}

/** Uma linha: a escolha que o núcleo faria agora, ou que não escolhe nenhuma. */
export function escolhaTexto(a: AgenteContasView): string {
  return a.escolha.conta === null
    ? t("No account chosen now")
    : t("Chosen now: {account}", { account: a.escolha.conta });
}

/** Aceita a sugestão por perfil só no formato que o Rust manda. */
export function visaoSugestaoValida(
  value: unknown,
): value is SugestaoContaVisao {
  if (value === null || typeof value !== "object") return false;
  const s = value as SugestaoContaVisao;
  return (
    (s.conta === null || typeof s.conta === "string") &&
    typeof s.motivo === "string"
  );
}

/** Opções do seletor de prévia por perfil de carga. */
export function opcoesDePerfil(): ["" | PerfilSugestao, string][] {
  return [
    ["", t("Choose a profile to preview")],
    ["curto", t("Short (5 hours window)")],
    ["longo", t("Long (weekly window)")],
  ];
}

/** Uma linha: a conta sugerida para o perfil escolhido, ou que nenhuma seria escolhida. */
export function sugestaoTexto(s: SugestaoContaVisao): string {
  return s.conta === null
    ? t("Suggested account: none")
    : t("Suggested account: {account}", { account: s.conta });
}
