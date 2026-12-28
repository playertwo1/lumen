// Memória no Hub (AP05a, painel): a parte pura da seção "O que o Lumen aprendeu". Quem lê, esquece
// e decide é o Rust (src-tauri/src/proativo/memoria_hub.rs e memoria.rs); aqui só se valida a visão,
// se rotula a origem e o tipo, e se diz qual pedido cada botão manda. Sem timer: a lista é lida
// quando a página abre e depois de cada ação.

import { N_, t } from "../i18n/runtime";
import { ask, type AskResult } from "./ask";
import type { PreparedActionView } from "./esperando-voce";

export type OrigemMemoria = "declarado" | "inferido";
export type TipoMemoria = "temporaria" | "diaria" | "permanente";

export interface ItemMemoria {
  /** Id opaco: é o que "Esquecer" manda de volta. Nunca o id interno. */
  id: string;
  /** Pessoa ou assunto e o valor, curtos. */
  rotulo: string;
  fonte: string;
  quandoMs: number;
  origem: OrigemMemoria;
  tipo: TipoMemoria;
  /** Por que o Lumen usa esta memória (texto do núcleo). */
  motivo: string;
  /** Campos opcionais usados na edição e filtro do Hub. */
  sujeito?: string;
  valor?: string;
  categoria?: string;
  confirmada?: boolean;
}

export interface VisaoMemoria {
  /** Verdadeiro quando o cofre não abre: a tela mostra a linha de bloqueio, sem botões. */
  bloqueada: boolean;
  itens: ItemMemoria[];
}

export interface FonteMemoria {
  id: string;
  nome: string;
  aprendizado: boolean;
}

export interface CriterioEsquecimentoMemoria {
  pessoa?: string;
  assunto?: string;
  inicioMs?: number;
  fimMs?: number;
}

export interface SugestaoOnboardingMemoria {
  id: string;
  titulo: string;
  sujeito: string;
  categoria: string;
  placeholder: string;
}

/** Fatos opcionais leves (L-DU9): pré-preenchem o formulário sem forçar entrevista. */
export const SUGESTOES_ONBOARDING_MEMORIA: readonly SugestaoOnboardingMemoria[] =
  [
    {
      id: "tom",
      titulo: N_("Response tone"),
      sujeito: N_("Response tone"),
      categoria: "preferencia",
      placeholder: N_("E.g., direct, short, and in Portuguese"),
    },
    {
      id: "foco",
      titulo: N_("Focus hours"),
      sujeito: N_("Focus hours"),
      categoria: "rotina",
      placeholder: N_("E.g., mornings reserved for focused work"),
    },
    {
      id: "prioridade",
      titulo: N_("Focus of the week"),
      sujeito: N_("Focus of the week"),
      categoria: "contexto",
      placeholder: N_("E.g., deliver the project review"),
    },
  ];

export const MemoriaBridge = {
  visao: () => ask<VisaoMemoria>("proativo_memoria"),
  criar: (
    sujeito: string,
    valor: string,
    categoria?: string,
    permanente = true,
  ) =>
    ask<VisaoMemoria>("proativo_memoria_criar", {
      sujeito,
      valor,
      categoria,
      permanente,
    }),
  corrigir: (id: string, novoValor: string) =>
    ask<VisaoMemoria>("proativo_memoria_corrigir", { id, novoValor }),
  confirmar: (id: string) =>
    ask<VisaoMemoria>("proativo_memoria_confirmar", { id }),
  esquecer: (id: string) =>
    ask<VisaoMemoria>("proativo_memoria_esquecer", { id }),
  esquecerTudo: () => ask<VisaoMemoria>("proativo_memoria_esquecer_tudo"),
  esquecerCriterio: (pedido: CriterioEsquecimentoMemoria) =>
    ask<VisaoMemoria>("proativo_memoria_esquecer_criterio", { pedido }),
  fontes: () => ask<FonteMemoria[]>("proativo_memoria_fontes"),
  definirFonte: (id: string, aprendizado: boolean) =>
    ask<FonteMemoria[]>("proativo_memoria_fonte_definir", { id, aprendizado }),
};

export interface MemoryQueueBridge {
  confirmar(id: string): Promise<AskResult<VisaoMemoria>>;
  corrigir(id: string, novoValor: string): Promise<AskResult<VisaoMemoria>>;
  esquecer(id: string): Promise<AskResult<VisaoMemoria>>;
}

export interface MemoryQueueHandlerHost {
  busy: Set<string>;
  isAlive: () => boolean;
  setFeedback: (message: string) => void;
  removeItem: (itemId: string) => void;
  reload: () => void;
  draw: () => void;
  bridge?: MemoryQueueBridge;
}

export interface MemoryQueueHandlers {
  onConfirmMemory: (item: PreparedActionView) => void;
  onEditMemory: (item: PreparedActionView, novoValor: string) => Promise<void>;
  onForgetMemory: (item: PreparedActionView) => void;
}

/**
 * Manipuladores compartilhados para cartões `confirm_memory` na fila "Esperando você"
 * (Ilha e Hub), gravando sempre em `memoria_hub` via `MemoriaBridge`.
 */
export function createMemoryQueueHandlers(
  host: MemoryQueueHandlerHost,
): MemoryQueueHandlers {
  const bridge = host.bridge ?? MemoriaBridge;
  return {
    onConfirmMemory: (item) => {
      const memoryId = item.memoryProposal?.memoryId;
      if (!memoryId || host.busy.has(item.id)) return;
      host.busy.add(item.id);
      host.draw();
      void bridge
        .confirmar(memoryId)
        .then((res) => {
          if (!host.isAlive()) return;
          if (!res.ok) {
            host.setFeedback(res.error);
            return;
          }
          host.removeItem(item.id);
          host.setFeedback(t("Memory confirmed."));
          host.reload();
        })
        .finally(() => {
          host.busy.delete(item.id);
          if (host.isAlive()) host.draw();
        });
    },
    onEditMemory: async (item, novoValor) => {
      const memoryId = item.memoryProposal?.memoryId;
      if (!memoryId || host.busy.has(item.id)) return;
      host.busy.add(item.id);
      let falhou = false;
      try {
        const res = await bridge.corrigir(memoryId, novoValor);
        if (!host.isAlive()) return;
        if (!res.ok) {
          falhou = true;
          host.setFeedback(res.error);
          throw new Error(res.error);
        }
        host.removeItem(item.id);
        host.setFeedback(t("Memory updated."));
        host.reload();
      } finally {
        host.busy.delete(item.id);
        // Na falha o formulário de correção fica aberto com o texto do dono: redesenhar apagaria isso.
        if (host.isAlive() && !falhou) host.draw();
      }
    },
    onForgetMemory: (item) => {
      const memoryId = item.memoryProposal?.memoryId;
      if (!memoryId || host.busy.has(item.id)) return;
      host.busy.add(item.id);
      host.draw();
      void bridge
        .esquecer(memoryId)
        .then((res) => {
          if (!host.isAlive()) return;
          if (!res.ok) {
            host.setFeedback(res.error);
            return;
          }
          host.removeItem(item.id);
          host.setFeedback(t("Memory forgotten."));
          host.reload();
        })
        .finally(() => {
          host.busy.delete(item.id);
          if (host.isAlive()) host.draw();
        });
    },
  };
}

const ORIGENS: readonly string[] = ["declarado", "inferido"];
const TIPOS: readonly string[] = ["temporaria", "diaria", "permanente"];

/** Aceita a visão só no formato que o Rust manda; a resposta de outras pontes não passa. */
export function visaoMemoriaValida(value: unknown): value is VisaoMemoria {
  if (value === null || typeof value !== "object") return false;
  const v = value as VisaoMemoria;
  return (
    typeof v.bloqueada === "boolean" &&
    Array.isArray(v.itens) &&
    v.itens.every(
      (i) =>
        i !== null &&
        typeof i === "object" &&
        typeof i.id === "string" &&
        typeof i.rotulo === "string" &&
        typeof i.fonte === "string" &&
        typeof i.quandoMs === "number" &&
        typeof i.motivo === "string" &&
        ORIGENS.includes(i.origem) &&
        TIPOS.includes(i.tipo) &&
        (i.sujeito === undefined || typeof i.sujeito === "string") &&
        (i.valor === undefined || typeof i.valor === "string") &&
        (i.categoria === undefined || typeof i.categoria === "string") &&
        (i.confirmada === undefined || typeof i.confirmada === "boolean"),
    )
  );
}

/** Aceita a lista de fontes só no formato do Rust. */
export function fontesMemoriaValidas(value: unknown): value is FonteMemoria[] {
  return (
    Array.isArray(value) &&
    value.every(
      (f) =>
        f !== null &&
        typeof f === "object" &&
        typeof (f as FonteMemoria).id === "string" &&
        typeof (f as FonteMemoria).nome === "string" &&
        typeof (f as FonteMemoria).aprendizado === "boolean",
    )
  );
}

function parseDataLocal(
  raw: string,
): { year: number; month: number; day: number } | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(raw.trim());
  if (!m) return null;
  const year = Number(m[1]);
  const month = Number(m[2]);
  const day = Number(m[3]);
  const d = new Date(year, month - 1, day, 0, 0, 0, 0);
  if (
    d.getFullYear() !== year ||
    d.getMonth() !== month - 1 ||
    d.getDate() !== day
  ) {
    return null;
  }
  return { year, month, day };
}

/** Início do dia (`00:00:00.000`) no fuso local para uma data `YYYY-MM-DD`. */
export function inicioDoDiaLocalMs(raw: string): number | null {
  const p = parseDataLocal(raw);
  if (!p) return null;
  return new Date(p.year, p.month - 1, p.day, 0, 0, 0, 0).getTime();
}

/** Fim do dia (`23:59:59.999`) no fuso local para uma data `YYYY-MM-DD`. */
export function fimDoDiaLocalMs(raw: string): number | null {
  const p = parseDataLocal(raw);
  if (!p) return null;
  return new Date(p.year, p.month - 1, p.day, 23, 59, 59, 999).getTime();
}

function formatarDataBr(raw: string): string {
  const p = parseDataLocal(raw);
  if (!p) return raw;
  const two = (n: number) => String(n).padStart(2, "0");
  return `${two(p.day)}/${two(p.month)}/${p.year}`;
}

export type CampoCriterioEsquecimento = "pessoa" | "assunto" | "inicio" | "fim";

/**
 * Valida os campos de esquecimento seletivo, converte as datas locais em
 * `inicioMs`/`fimMs` (com o dia final inteiro) e gera a frase de confirmação.
 */
export function montarCriterioEsquecimento(input: {
  pessoa: string;
  assunto: string;
  inicio: string;
  fim: string;
}):
  | { pedido: CriterioEsquecimentoMemoria; resumo: string }
  | { error: string; campos: CampoCriterioEsquecimento[] } {
  const pessoa = input.pessoa.trim();
  const assunto = input.assunto.trim();
  const inicio = input.inicio.trim();
  const fim = input.fim.trim();

  if (!pessoa && !assunto && !inicio && !fim) {
    return {
      error: "Preencha pessoa, assunto ou período para esquecer.",
      campos: ["pessoa", "assunto", "inicio", "fim"],
    };
  }

  let inicioMs: number | undefined;
  if (inicio) {
    const ms = inicioDoDiaLocalMs(inicio);
    if (ms === null) {
      return { error: "Data inicial inválida.", campos: ["inicio"] };
    }
    inicioMs = ms;
  }

  let fimMs: number | undefined;
  if (fim) {
    const ms = fimDoDiaLocalMs(fim);
    if (ms === null) {
      return { error: "Data final inválida.", campos: ["fim"] };
    }
    fimMs = ms;
  }

  if (inicioMs !== undefined && fimMs !== undefined && inicioMs > fimMs) {
    return {
      error: "A data final precisa ser igual ou posterior à data inicial.",
      campos: ["inicio", "fim"],
    };
  }

  const partes: string[] = [];
  if (pessoa) partes.push(`pessoa “${pessoa}”`);
  if (assunto) partes.push(`assunto “${assunto}”`);
  if (inicio && fim) {
    partes.push(`de ${formatarDataBr(inicio)} até ${formatarDataBr(fim)}`);
  } else if (inicio) {
    partes.push(`a partir de ${formatarDataBr(inicio)}`);
  } else if (fim) {
    partes.push(`até ${formatarDataBr(fim)}`);
  }

  const pedido: CriterioEsquecimentoMemoria = {
    ...(pessoa ? { pessoa } : {}),
    ...(assunto ? { assunto } : {}),
    ...(inicioMs !== undefined ? { inicioMs } : {}),
    ...(fimMs !== undefined ? { fimMs } : {}),
  };

  return {
    pedido,
    resumo: `Esquecer memórias de ${partes.join(", ")}? Não dá para desfazer.`,
  };
}

/** Esquecer tudo só se oferece quando há o que esquecer e o cofre abre. */
export function podeEsquecerTudo(v: VisaoMemoria): boolean {
  return !v.bloqueada && v.itens.length > 0;
}

/** Normaliza texto para filtro insensível a maiúsculas e acentos. */
export function normalizarBuscaMemoria(texto: string): string {
  return texto
    .normalize("NFD")
    .replace(/\p{Diacritic}/gu, "")
    .toLowerCase()
    .trim();
}

/** Filtra memórias por texto livre em rótulo, assunto, valor, categoria, motivo ou fonte. */
export function filtrarItensMemoria(
  itens: readonly ItemMemoria[],
  busca: string,
): ItemMemoria[] {
  const termo = normalizarBuscaMemoria(busca);
  if (!termo) return [...itens];
  return itens.filter((item) => {
    const alvo = normalizarBuscaMemoria(
      [
        item.rotulo,
        item.sujeito ?? "",
        item.valor ?? "",
        item.categoria ?? "",
        item.motivo,
        item.fonte,
      ].join(" "),
    );
    return alvo.includes(termo);
  });
}

/** Itens ainda não permanentes ou não confirmados podem ser confirmados pelo dono. */
export function podeConfirmarMemoria(item: ItemMemoria): boolean {
  return item.tipo !== "permanente" || item.confirmada === false;
}

/** Preferência inferida pelo Lumen que ainda aguarda confirmação explícita do dono. */
export function isMemoriaInferidaPendente(item: ItemMemoria): boolean {
  return item.origem === "inferido" && item.confirmada === false;
}

/** Ordena memórias colocando inferências pendentes de confirmação no topo (recorrentes primeiro). */
export function ordenarItensMemoria(
  itens: readonly ItemMemoria[],
): ItemMemoria[] {
  const pendentes: ItemMemoria[] = [];
  const demais: ItemMemoria[] = [];
  for (const item of itens) {
    if (isMemoriaInferidaPendente(item)) pendentes.push(item);
    else demais.push(item);
  }
  pendentes.sort((a, b) => {
    const recA = a.tipo === "diaria" ? 0 : 1;
    const recB = b.tipo === "diaria" ? 0 : 1;
    if (recA !== recB) return recA - recB;
    return b.quandoMs - a.quandoMs;
  });
  return [...pendentes, ...demais];
}

/** Valor inicial para o campo de edição de uma memória existente. */
export function valorInicialEdicao(item: ItemMemoria): string {
  if (typeof item.valor === "string" && item.valor.trim().length > 0) {
    return item.valor;
  }
  const idx = item.rotulo.indexOf(": ");
  return idx >= 0 ? item.rotulo.slice(idx + 2) : item.rotulo;
}

export function origemLabel(origem: OrigemMemoria): string {
  return origem === "declarado" ? t("Told by you") : t("Inferred by Lumen");
}

export function tipoLabel(tipo: TipoMemoria): string {
  switch (tipo) {
    case "temporaria":
      return t("Temporary");
    case "diaria":
      return t("Daily");
    default:
      return t("Permanent");
  }
}

/** Data curta do aprendizado, no fuso do computador. */
export function quandoLabel(ms: number): string {
  return new Date(ms).toLocaleDateString("pt-BR", {
    day: "2-digit",
    month: "2-digit",
    year: "numeric",
  });
}
