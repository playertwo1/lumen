// Propostas de rotina (AP05c, editor no Hub): a parte pura da seção. Quem valida, aprova e recusa é
// o Rust (src-tauri/src/proativo/proposta_hub.rs e proposta.rs); aqui só se rotula a ficha e se diz
// qual pedido ela manda. A ficha não tem valor digitado: só o nome do parâmetro ou a tecla fixa.
// Sem timer: a lista é lida quando a página abre e depois de cada ação.

import { ask } from "./ask";
import { t } from "../i18n/runtime";

export type ValorPasso =
  | { tipo: "parametro"; nome: string }
  | { tipo: "tecla"; nome: string }
  | { tipo: "nenhum" };

export interface PassoProposta {
  /** `app:Tipo`, por exemplo `Planilha:Clique`. */
  ferramenta: string;
  /** Id estável do controle; vazio quando foi removido. */
  referencia: string;
  valor: ValorPasso;
}

export interface PassoSimulado {
  /** Começa em 1. */
  ordem: number;
  ferramenta: string;
  referencia: string;
  /** Frase em pt-BR sem valor digitado. */
  resultadoEsperado: string;
  /** Pede clique a cada execução, nunca lembrado. */
  pedeConfirmacao: boolean;
}

export interface SimulacaoProposta {
  /** A versão simulada: a tela confere com a versão que o dono vê. */
  versao: number;
  gatilho: string;
  frequencia: string;
  ferramentas: string[];
  destinos: string[];
  permissoes: string[];
  /** Destinos sem a permissão correspondente: a rotina não roda neles. */
  semPermissao: string[];
  resultadoEsperado: string;
  passos: number;
  passosSimulados: PassoSimulado[];
}

export interface FichaProposta {
  id: string;
  versao: number;
  simulacao: SimulacaoProposta;
  passos: PassoProposta[];
  parametros: string[];
  /** As frequências que o editor oferece. */
  frequencias: string[];
  aprovada: boolean;
  /** A impressão da versão que está na tela. Aprovar manda esta mesma impressão. */
  impressao: string;
  /** O motivo do validador; `null` quando a versão é válida. */
  erro: string | null;
}

/** O que o editor pode mudar: a frequência, ou a referência de um passo. */
export type CampoEdicao =
  | { tipo: "frequencia"; valor: string }
  | { tipo: "alvo"; passo: number; referencia: string };

/** Uma versão anterior na lista. Sem valor digitado: só o que o dono lê antes de comparar ou restaurar. */
export interface VersaoProposta {
  versao: number;
  frequencia: string;
  passos: number;
  destinos: string[];
  resultadoEsperado: string;
  /** A versão chegou a ser aprovada. */
  aprovada: boolean;
}

/** O que mudou entre uma versão anterior e a atual, como o Rust devolve. Só texto curto. */
export interface DiferencasProposta {
  frequenciaMudou: boolean;
  permissoesMudaram: boolean;
  destinosMudaram: boolean;
  ferramentasMudaram: boolean;
  resultadoMudou: boolean;
  passosAdicionados: number[];
  passosRemovidos: number[];
  passosAlterados: number[];
  /** Uma linha em pt-BR por diferença. */
  linhas: string[];
}

export const PropostasBridge = {
  list: () => ask<FichaProposta[]>("proativo_propostas"),
  editar: (id: string, versao: number, campo: CampoEdicao) =>
    ask<FichaProposta[]>("proativo_proposta_editar", {
      pedido: { id, versao, campo },
    }),
  aprovar: (id: string, versao: number, impressao: string) =>
    ask<FichaProposta[]>("proativo_proposta_aprovar", {
      pedido: { id, versao, impressao },
    }),
  recusar: (id: string, versao: number) =>
    ask<FichaProposta[]>("proativo_proposta_recusar", {
      pedido: { id, versao },
    }),
  /** Só leitura: a simulação não grava, não aprova e não roda nada. */
  simular: (id: string, versao: number) =>
    ask<SimulacaoProposta>("proativo_proposta_simular", {
      pedido: { id, versao },
    }),
  /** Só leitura: as versões anteriores, da mais nova para a mais antiga. */
  versoes: (id: string, versao: number) =>
    ask<VersaoProposta[]>("proativo_proposta_versoes", {
      pedido: { id, versao },
    }),
  /** Só leitura: compara a versão `outra` com a atual, que é a `versao` que a tela mostra. */
  comparar: (id: string, versao: number, outra: number) =>
    ask<DiferencasProposta>("proativo_proposta_comparar", {
      pedido: { id, versao, outra },
    }),
  /** Restaura `restaurar` como versão nova, pendente de aprovação. Devolve as fichas. */
  restaurar: (id: string, versao: number, restaurar: number) =>
    ask<FichaProposta[]>("proativo_proposta_restaurar", {
      pedido: { id, versao, restaurar },
    }),
};

/** Aceita a lista de versões só no formato do Rust. */
export function versoesPropostaValidas(
  value: unknown,
): value is VersaoProposta[] {
  return (
    Array.isArray(value) &&
    value.every(
      (v) =>
        v !== null &&
        typeof v === "object" &&
        typeof (v as VersaoProposta).versao === "number" &&
        typeof (v as VersaoProposta).resultadoEsperado === "string" &&
        typeof (v as VersaoProposta).aprovada === "boolean" &&
        Array.isArray((v as VersaoProposta).destinos),
    )
  );
}

/** Aceita a comparação só no formato do Rust. */
export function diferencasPropostaValidas(
  value: unknown,
): value is DiferencasProposta {
  if (value === null || typeof value !== "object") return false;
  const d = value as DiferencasProposta;
  return (
    typeof d.frequenciaMudou === "boolean" &&
    typeof d.permissoesMudaram === "boolean" &&
    typeof d.destinosMudaram === "boolean" &&
    typeof d.ferramentasMudaram === "boolean" &&
    typeof d.resultadoMudou === "boolean" &&
    Array.isArray(d.passosAdicionados) &&
    Array.isArray(d.passosRemovidos) &&
    Array.isArray(d.passosAlterados) &&
    Array.isArray(d.linhas) &&
    d.linhas.every((l) => typeof l === "string")
  );
}

/** Aceita a simulação só no formato que o Rust devolve. */
export function simulacaoPropostaValida(
  value: unknown,
): value is SimulacaoProposta {
  if (value === null || typeof value !== "object") return false;
  const s = value as SimulacaoProposta;
  return (
    typeof s.versao === "number" &&
    typeof s.gatilho === "string" &&
    typeof s.frequencia === "string" &&
    Array.isArray(s.ferramentas) &&
    Array.isArray(s.destinos) &&
    Array.isArray(s.permissoes) &&
    Array.isArray(s.semPermissao) &&
    typeof s.resultadoEsperado === "string" &&
    Array.isArray(s.passosSimulados) &&
    s.passosSimulados.every(
      (p) =>
        p !== null &&
        typeof p === "object" &&
        typeof p.ordem === "number" &&
        typeof p.resultadoEsperado === "string" &&
        typeof p.pedeConfirmacao === "boolean",
    )
  );
}

/** Os números dos passos que pedem clique a cada vez, como texto. */
export function passosComConfirmacao(sim: SimulacaoProposta): string[] {
  return sim.passosSimulados
    .filter((p) => p.pedeConfirmacao)
    .map((p) => String(p.ordem));
}

/** Aceita a lista só no formato da ficha; a resposta de outras pontes não passa. */
export function fichasPropostasValidas(
  value: unknown,
): value is FichaProposta[] {
  return (
    Array.isArray(value) &&
    value.every(
      (f) =>
        f !== null &&
        typeof f === "object" &&
        typeof (f as FichaProposta).id === "string" &&
        typeof (f as FichaProposta).versao === "number" &&
        typeof (f as FichaProposta).impressao === "string" &&
        typeof (f as FichaProposta).aprovada === "boolean" &&
        Array.isArray((f as FichaProposta).passos) &&
        Array.isArray((f as FichaProposta).frequencias) &&
        (f as FichaProposta).simulacao !== null &&
        typeof (f as FichaProposta).simulacao === "object",
    )
  );
}

/** Uma proposta com erro do validador não oferece aprovar; recusar sempre oferece. */
export function podeAprovar(f: FichaProposta): boolean {
  return !f.aprovada && f.erro === null;
}

/** O que o passo pede do dono antes de rodar. Nunca mostra um valor digitado. */
export function valorLabel(v: ValorPasso): string {
  switch (v.tipo) {
    case "parametro":
      return t("Value to fill before running: {name}", { name: v.nome });
    case "tecla":
      return t("Key: {name}", { name: v.nome });
    default:
      return t("No value");
  }
}

/** Lista separada por vírgula, ou "Nenhum" quando não há item. */
export function listaTexto(itens: string[]): string {
  return itens.length > 0 ? itens.join(", ") : t("None");
}
