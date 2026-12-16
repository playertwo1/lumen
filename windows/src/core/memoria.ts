// Memória no Hub (AP05a, painel): a parte pura da seção "O que o Lumen aprendeu". Quem lê, esquece
// e decide é o Rust (src-tauri/src/proativo/memoria_hub.rs e memoria.rs); aqui só se valida a visão,
// se rotula a origem e o tipo, e se diz qual pedido cada botão manda. Sem timer: a lista é lida
// quando a página abre e depois de cada ação.

import { t } from "../i18n/i18n";
import { ask } from "./ask";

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
}

export interface VisaoMemoria {
  /** Verdadeiro quando o cofre não abre: a tela mostra a linha de bloqueio, sem botões. */
  bloqueada: boolean;
  itens: ItemMemoria[];
}

export const MemoriaBridge = {
  visao: () => ask<VisaoMemoria>("proativo_memoria"),
  esquecer: (id: string) =>
    ask<VisaoMemoria>("proativo_memoria_esquecer", { id }),
  esquecerTudo: () => ask<VisaoMemoria>("proativo_memoria_esquecer_tudo"),
};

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
        TIPOS.includes(i.tipo),
    )
  );
}

/** Esquecer tudo só se oferece quando há o que esquecer e o cofre abre. */
export function podeEsquecerTudo(v: VisaoMemoria): boolean {
  return !v.bloqueada && v.itens.length > 0;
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
