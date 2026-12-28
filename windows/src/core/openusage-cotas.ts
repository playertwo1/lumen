// As cotas do OpenUsage para a aba Agentes do painel. O Rust lê o roteador (cotas_openusage.rs) e devolve
// as janelas de cada conta com o % livre e a data de renovação da semanal, se houver. Aqui fica o formato
// e a regra do que a tela mostra em cada caso: ausente, sem resposta, sem contas, ou as janelas. Nunca 0 %
// no lugar de "não sei": uma janela sem número some, e um estado sem dados diz o que falta.

import { t } from "../i18n/runtime";
import { planColor, PLAN_TEXT, resetLabel } from "./plan";

export interface JanelaCotaDto {
  /** A chave do roteador: "session", "weekly", "gemini-5h", "gemini-weekly", "3p-5h", "3p-weekly". */
  janela: string;
  /** Quanto sobra na janela, em % (o "livre" do OpenUsage). */
  livrePct: number;
  /** A leitura está atual (o roteador disse "current"). */
  atual: boolean;
  /** Minutos desde a leitura; null quando o roteador não disse. */
  minutos: number | null;
  /** Quando a janela renova, em ISO UTC; null quando o OpenUsage não disse (a de 5 h quase sempre). */
  renovaEm: string | null;
}

export interface ContaCotaDto {
  /** O provedor do roteador: "claude", "antigravity", "codex", "grok". */
  provedor: string;
  /** A instância do T3 para essa conta (ex.: "claudeAgent_fael"). */
  instancia: string;
  janelas: JanelaCotaDto[];
}

export interface CotasOpenUsage {
  /** "ok": o roteador respondeu; "ausente": o OpenUsage não está instalado; "indisponivel": instalado, sem resposta. */
  estado: "ok" | "ausente" | "indisponivel";
  contas: ContaCotaDto[];
}

/** Uma barra da tela: o que sobra (a barra), a cor pelo nível de uso, o rótulo da janela e a renovação. */
export interface CotaLinha {
  rotulo: string;
  livrePct: number;
  cor: string;
  /** "Renova em …", ou o aviso de que o OpenUsage não disse; sempre há um texto. */
  renova: string;
  /** A leitura desta janela está velha: a tela avisa há quantos minutos. */
  velha: string | null;
}

export interface CotaConta {
  nome: string;
  instancia: string;
  linhas: CotaLinha[];
}

/** O que a aba mostra: lendo, ausente, indisponível, sem contas, ou as contas com suas janelas. */
export type CotasView =
  | { estado: "lendo" }
  | { estado: "ausente" }
  | { estado: "indisponivel" }
  | { estado: "vazio" }
  | { estado: "ok"; contas: CotaConta[] };

/** O nome do provedor como o usuário conhece (o roteador manda a chave curta). */
export function nomeDoProvedor(provedor: string): string {
  switch (provedor) {
    case "claude":
      return "Claude Code";
    case "codex":
      return "Codex";
    case "antigravity":
      return "Antigravity";
    case "grok":
      return "Grok";
    default:
      return provedor;
  }
}

/** O rótulo de uma janela em palavras: "5 h", "Semana", "Gemini · semana", "Outros modelos · 5 h". */
export function rotuloDaJanela(janela: string): string {
  const cinco = PLAN_TEXT.fiveHours;
  const semana = PLAN_TEXT.week;
  switch (janela) {
    case "session":
      return cinco;
    case "weekly":
      return semana;
    case "gemini-5h":
      return t("{model} · {window}", { model: "Gemini", window: cinco });
    case "gemini-weekly":
      return t("{model} · {window}", { model: "Gemini", window: semana });
    case "3p-5h":
      return t("{model} · {window}", {
        model: t("Other models"),
        window: cinco,
      });
    case "3p-weekly":
      return t("{model} · {window}", {
        model: t("Other models"),
        window: semana,
      });
    default:
      return janela;
  }
}

/** A renovação em palavras: "Renova em sex 9:00" quando a data é futura; sem data, o aviso do OpenUsage. */
function renovacao(janela: JanelaCotaDto, now: number): string {
  const ms = janela.renovaEm ? Date.parse(janela.renovaEm) : Number.NaN;
  if (!Number.isFinite(ms)) return t("Renewal time not reported by OpenUsage");
  if (ms <= now) return PLAN_TEXT.resetting;
  const when = resetLabel({ usedPct: 0, resetsAt: ms }, true, now);
  return t("Renews {when}", { when });
}

/** O aviso de frescura de uma janela: a leitura velha diz há quantos minutos; sem minutos, nada. */
function velhice(janela: JanelaCotaDto): string | null {
  if (janela.atual || janela.minutos === null) return null;
  return t("Old reading: {min} min ago", { min: janela.minutos });
}

/** Uma janela com número válido vira uma linha; os valores fora de 0–100 não se mostram. */
function linhaDe(janela: JanelaCotaDto, now: number): CotaLinha | null {
  if (!Number.isFinite(janela.livrePct)) return null;
  const livre = Math.min(100, Math.max(0, janela.livrePct));
  return {
    rotulo: rotuloDaJanela(janela.janela),
    livrePct: livre,
    // A cor segue o uso (100 − livre), como no cartão do plano: pouco livre é vermelho.
    cor: planColor(100 - livre),
    renova: renovacao(janela, now),
    velha: velhice(janela),
  };
}

/** A visão da aba a partir da resposta do Rust. `null` é "ainda lendo". */
export function cotasView(
  resposta: CotasOpenUsage | null,
  now = Date.now(),
): CotasView {
  if (resposta === null) return { estado: "lendo" };
  if (resposta.estado === "ausente") return { estado: "ausente" };
  if (resposta.estado === "indisponivel") return { estado: "indisponivel" };
  const contas: CotaConta[] = [];
  for (const conta of resposta.contas) {
    const linhas = conta.janelas
      .map((j) => linhaDe(j, now))
      .filter((l): l is CotaLinha => l !== null);
    if (linhas.length > 0)
      contas.push({
        nome: nomeDoProvedor(conta.provedor),
        instancia: conta.instancia,
        linhas,
      });
  }
  return contas.length > 0 ? { estado: "ok", contas } : { estado: "vazio" };
}
