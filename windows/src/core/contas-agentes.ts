// Contas dos agentes (AP05d): a parte pura da seção "Contas dos agentes" do Hub. Quem lê a cota, escolhe
// a conta e guarda a fixada é o Rust (src-tauri/src/proativo/escolha_hub.rs). Aqui só se rotula a
// tela e se diz qual pedido o seletor manda. Cota desconhecida nunca aparece como cheia nem como zero:
// `livre: null` vira "cota desconhecida". Sem timer: lê quando a página abre e depois de cada troca.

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
  agentes: AgenteContasView[];
}

export const ContasBridge = {
  visao: () => ask<VisaoContas>("proativo_escolha"),
  fixar: (agente: string, conta: string | null) =>
    ask<VisaoContas>("proativo_escolha_fixar", { pedido: { agente, conta } }),
};

const ESTADOS = new Set(["ok", "ausente", "indisponivel"]);
const JANELAS = new Set<string>(["cinco_horas", "semanal"]);

function livreValido(v: unknown): v is number | null {
  return v === null || (typeof v === "number" && Number.isFinite(v));
}

function contaValida(c: unknown): c is ContaAgenteView {
  if (c === null || typeof c !== "object") return false;
  const o = c as ContaAgenteView;
  return (
    typeof o.id === "string" &&
    livreValido(o.livre) &&
    typeof o.fixada === "boolean" &&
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
    Array.isArray(v.agentes) &&
    v.agentes.every(agenteValido)
  );
}

/** "62 % livre", ou "cota desconhecida" quando não há leitura confiável. Nunca 0 % no lugar disso. */
export function livreLabel(livre: number | null): string {
  return livre === null
    ? t("Quota unknown")
    : t("{pct} % free", { pct: String(livre) });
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
 * As opções do seletor: "Automático" e cada conta com o saldo. Uma conta fixada que sumiu da leitura
 * continua na lista, marcada, para o dono ver que a fila aguarda por ela.
 */
export function opcoesDoSeletor(a: AgenteContasView): [string, string][] {
  const opcoes: [string, string][] = [["", t("Automatic")]];
  for (const c of a.contas)
    opcoes.push([c.id, `${c.id} · ${livreLabel(c.livre)}`]);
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
