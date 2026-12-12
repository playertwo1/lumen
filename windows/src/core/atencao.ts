// Modo silencioso e fila de atenção: a parte pura. Com a tela bloqueada, numa apresentação, num app em
// tela cheia ou com o "não perturbe" do Windows ligado, a ilha não aparece por um aviso novo: o aviso entra
// numa fila, agrupado por app e conversa. Fora disso, as aparições têm um intervalo mínimo entre si.
// Quando o dono volta, a fila vira um resumo só: "Enquanto você estava fora: N avisos".
//
// A ideia (silenciar, enfileirar, agrupar, limitar e resumir ao voltar) vem de NoticeQuiet.cs e
// AttentionCoordinator.cs do BrimDeck (Apache-2.0); aqui é um desenho próprio, sem relógio nem DOM: quem
// chama passa o instante e o estado. O texto dos avisos só vive na memória da página.

export type FonteAtencao = "windows" | "whatsapp" | "mail";

/** Por que a ilha está calada; `null` quando pode aparecer. */
export type Silencio =
  | "bloqueada"
  | "tela-cheia"
  | "apresentacao"
  | "nao-perturbe"
  | null;

export interface EstadoSilencio {
  locked: boolean;
  busy: "tela-cheia" | "apresentacao" | "nao-perturbe" | null;
}

export function silencioDe(
  estado: EstadoSilencio | null | undefined,
): Silencio {
  if (!estado) return null;
  if (estado.locked) return "bloqueada";
  return estado.busy ?? null;
}

export interface ItemAtencao<T> {
  fonte: FonteAtencao;
  /** O nome do app (ou "WhatsApp", "E-mail"). */
  app: string;
  /** A conversa ou o remetente: o que junta avisos da mesma origem. */
  conversa: string;
  /** Instante da chegada (ms). */
  quando: number;
  /** O que fazer ao aparecer (a página guarda o que precisa para repetir a aparição). */
  carga: T;
}

export interface GrupoAtencao {
  fonte: FonteAtencao;
  app: string;
  conversa: string;
  total: number;
  /** Instante do mais novo do grupo. */
  ultimo: number;
}

export interface ResumoAtencao<T> {
  total: number;
  /** Do grupo mais recente para o mais antigo. */
  grupos: GrupoAtencao[];
  /** O último item de cada grupo, do mais antigo para o mais novo. */
  ultimos: ItemAtencao<T>[];
}

export type Decisao = "mostrar" | "fila" | "absorvido";

export const INTERVALO_PADRAO_MS = 4_000;
export const FILA_MAXIMA = 200;

export class FilaAtencao<T> {
  private itens: ItemAtencao<T>[] = [];
  private ultimaAparicao = -Infinity;
  private readonly intervalo: number;
  private readonly maximo: number;

  constructor(
    intervaloMs: number = INTERVALO_PADRAO_MS,
    maximo: number = FILA_MAXIMA,
  ) {
    this.intervalo = intervaloMs;
    this.maximo = maximo;
  }

  /**
   * Um aviso chegou. Calada a ilha, ele espera na fila; livre, aparece se passou o intervalo desde a última
   * aparição e, se não passou, é absorvido (fica na lista do app, sem nova aparição). Com `limitar` falso
   * (fontes que já controlam o próprio ritmo) o intervalo não se aplica, mas a aparição conta para as outras fontes.
   */
  oferecer(
    item: ItemAtencao<T>,
    silencio: Silencio,
    agora: number,
    limitar = true,
  ): Decisao {
    if (silencio !== null) {
      this.itens.push(item);
      if (this.itens.length > this.maximo)
        this.itens.splice(0, this.itens.length - this.maximo);
      return "fila";
    }
    if (limitar && agora - this.ultimaAparicao < this.intervalo)
      return "absorvido";
    this.ultimaAparicao = agora;
    return "mostrar";
  }

  get total(): number {
    return this.itens.length;
  }

  get vazia(): boolean {
    return this.itens.length === 0;
  }

  /** O dono voltou: tudo o que esperava vira um resumo e a fila esvazia. */
  liberar(agora: number): ResumoAtencao<T> | null {
    if (this.itens.length === 0) return null;
    const itens = this.itens;
    this.itens = [];
    this.ultimaAparicao = agora;
    const mapa = new Map<
      string,
      { grupo: GrupoAtencao; ultimo: ItemAtencao<T> }
    >();
    for (const item of itens) {
      const chave = `${item.fonte}|${item.app}|${item.conversa}`;
      const achado = mapa.get(chave);
      if (achado) {
        achado.grupo.total += 1;
        if (item.quando >= achado.grupo.ultimo) {
          achado.grupo.ultimo = item.quando;
          achado.ultimo = item;
        }
      } else {
        mapa.set(chave, {
          grupo: {
            fonte: item.fonte,
            app: item.app,
            conversa: item.conversa,
            total: 1,
            ultimo: item.quando,
          },
          ultimo: item,
        });
      }
    }
    const todos = [...mapa.values()];
    return {
      total: itens.length,
      // Mais recente primeiro; em empate, o que chegou depois na fila vem antes.
      grupos: todos
        .map((x, i) => ({ g: x.grupo, i }))
        .sort((a, b) => b.g.ultimo - a.g.ultimo || b.i - a.i)
        .map((x) => x.g),
      ultimos: todos.map((x) => x.ultimo).sort((a, b) => a.quando - b.quando),
    };
  }

  /** Descarta o que esperava (o dono olhou a ilha por conta própria). */
  limpar() {
    this.itens = [];
  }
}

export function resumoTitulo(total: number): string {
  return total === 1
    ? "Enquanto você estava fora: 1 aviso"
    : `Enquanto você estava fora: ${total} avisos`;
}

export function grupoLinha(g: GrupoAtencao): string {
  const quem =
    g.conversa && g.conversa !== g.app ? `${g.app}, ${g.conversa}` : g.app;
  return g.total === 1 ? quem : `${quem}: ${g.total}`;
}

export const NOMES_FONTE: Record<FonteAtencao, string> = {
  windows: "Windows",
  whatsapp: "WhatsApp",
  mail: "E-mail",
};

export function motivoSilencio(s: Silencio): string {
  switch (s) {
    case "bloqueada":
      return "Tela bloqueada";
    case "tela-cheia":
      return "App em tela cheia";
    case "apresentacao":
      return "Apresentação";
    case "nao-perturbe":
      return "Não perturbe do Windows";
    default:
      return "";
  }
}
