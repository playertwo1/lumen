// Construtor de rotinas por cliques (J9b): a parte pura. Monta a mesma `Entrada` que o editor de JSON
// montava (mesmo modelo, mesma impressão, mesmas guardas do Rust), mas a partir de escolhas: quando,
// passos com formulário gerado do schema da ferramenta, reordenar, modelos e prévia legível.
// O risco de cada passo vem do registro (`FerramentaView.risco`), nunca daqui. Sem timer, sem rede.
// Frases só em pt-BR (D-053.7).

import type {
  Entrada,
  FerramentaView,
  Horario,
  PassoView,
  RascunhoFrase,
  Risco,
  RotinaView,
} from "./rotinas";

export type Quando = "nenhum" | "dia" | "semana" | "uma_vez" | "vigia";

export interface PassoRascunho {
  ferramenta: string;
  argumentos: Record<string, unknown>;
}

export interface Rascunho {
  id: string | null;
  nome: string;
  quando: Quando;
  /** "HH:MM" */
  hora: string;
  /** 0 = segunda … 6 = domingo */
  dias: number[];
  /** aaaa-mm-dd, para "uma vez" */
  data: string;
  /** aaaa-mm-dd, fim opcional de "todo dia" e "dias da semana" */
  ate: string;
  vigia: string;
  passos: PassoRascunho[];
}

export const DIAS_CURTOS = [
  "seg",
  "ter",
  "qua",
  "qui",
  "sex",
  "sáb",
  "dom",
] as const;

export function rascunhoVazio(): Rascunho {
  return {
    id: null,
    nome: "",
    quando: "nenhum",
    hora: "08:00",
    dias: [],
    data: "",
    ate: "",
    vigia: "",
    passos: [],
  };
}

// ── Catálogo: nome, ícone e frase de cada ferramenta ──────────────────────────

interface Catalogo {
  nome: string;
  descricao: string;
  icone: string;
  /** Os valores de `acao` que o dono pode escolher (padrão: todos menos os de leitura). */
  acoes?: Record<string, string>;
  /** Os campos que cada ação usa (sem entrada: todos os do schema). */
  usa?: Record<string, string[]>;
  rotulos?: Record<string, string>;
  padrao?: Record<string, unknown>;
  resumo: (a: Record<string, unknown>) => string;
}

const num = (v: unknown, padrao = 0): number =>
  typeof v === "number" && Number.isFinite(v) ? v : padrao;
const txt = (v: unknown): string => (typeof v === "string" ? v.trim() : "");

const CATALOGO: Record<string, Catalogo> = {
  apps: {
    nome: "Abrir aplicativo",
    descricao: "Abre um programa do Menu Iniciar pelo nome.",
    icone: "grid",
    acoes: { abrir: "Abrir" },
    usa: { abrir: ["nome"] },
    rotulos: { nome: "Nome do aplicativo" },
    padrao: { acao: "abrir" },
    resumo: (a) =>
      txt(a.nome) ? `abrir ${txt(a.nome)}` : "abrir um aplicativo",
  },
  audio: {
    nome: "Volume",
    descricao: "Muda o volume ou liga e desliga o som.",
    icone: "volumeUp",
    acoes: {
      definir_volume: "Definir o volume",
      silenciar: "Silenciar",
      reativar_som: "Reativar o som",
    },
    usa: { definir_volume: ["nivel"], silenciar: [], reativar_som: [] },
    rotulos: { nivel: "Volume" },
    padrao: { acao: "definir_volume", nivel: 30 },
    resumo: (a) => {
      switch (a.acao) {
        case "silenciar":
          return "silenciar o som";
        case "reativar_som":
          return "reativar o som";
        default:
          return `volume em ${num(a.nivel)}%`;
      }
    },
  },
  brilho: {
    nome: "Brilho",
    descricao: "Muda o brilho da tela.",
    icone: "sun",
    rotulos: { nivel: "Brilho" },
    padrao: { nivel: 50 },
    resumo: (a) => `brilho em ${num(a.nivel)}%`,
  },
  bloquear_tela: {
    nome: "Bloquear a tela",
    descricao: "Bloqueia o Windows (pede a senha para voltar).",
    icone: "lock",
    resumo: () => "bloquear a tela",
  },
  janelas: {
    nome: "Organizar janelas",
    descricao:
      "Minimiza janelas, põe duas ou três lado a lado ou desfaz a última organização.",
    icone: "columns",
    acoes: {
      desfazer: "Desfazer a última organização",
      lado_a_lado: "Pôr lado a lado",
      minimizar: "Minimizar",
    },
    usa: { desfazer: [], lado_a_lado: ["alvos"], minimizar: ["alvo"] },
    rotulos: {
      alvo: "Número da janela",
      alvos: "Números das janelas, separados por vírgula",
    },
    padrao: { acao: "desfazer" },
    resumo: (a) => {
      switch (a.acao) {
        case "lado_a_lado":
          return "pôr as janelas lado a lado";
        case "minimizar":
          return "minimizar uma janela";
        default:
          return "desfazer a última organização das janelas";
      }
    },
  },
  midia: {
    nome: "Música e vídeo",
    descricao: "Toca, pausa ou troca a faixa do player ativo.",
    icone: "play",
    acoes: {
      tocar: "Tocar",
      pausar: "Pausar",
      proxima: "Próxima faixa",
      anterior: "Faixa anterior",
    },
    padrao: { acao: "pausar" },
    resumo: (a) => {
      const m: Record<string, string> = {
        tocar: "tocar a mídia",
        pausar: "pausar a mídia",
        proxima: "pular para a próxima faixa",
        anterior: "voltar a faixa",
      };
      return m[String(a.acao)] ?? "controlar a mídia";
    },
  },
  suspender: {
    nome: "Suspender",
    descricao: "Põe o computador para dormir.",
    icone: "pause",
    resumo: () => "suspender o computador",
  },
  desligar: {
    nome: "Desligar",
    descricao: "Desliga o computador.",
    icone: "nosign",
    resumo: () => "desligar o computador",
  },
  reiniciar: {
    nome: "Reiniciar",
    descricao: "Reinicia o computador.",
    icone: "undo",
    resumo: () => "reiniciar o computador",
  },
  ping: {
    nome: "Testar conexão",
    descricao: "Confere se o Lumen está respondendo. Não muda nada.",
    icone: "wave",
    resumo: () => "testar a conexão",
  },
  whatsapp_preparar_rascunho: {
    nome: "Preparar rascunho no WhatsApp",
    descricao:
      "Prepara um rascunho local no quadro de conversas a partir de uma resposta anterior. Nada é enviado sem seu clique.",
    icone: "chat",
    rotulos: {
      chat_id: "Conversa (ID)",
      msg_id: "Mensagem de referência (ID)",
    },
    resumo: (a) =>
      txt(a.chat_id)
        ? "preparar rascunho local no quadro de conversas"
        : "preparar rascunho no WhatsApp",
  },
};

export function nomeFerramenta(id: string): string {
  return CATALOGO[id]?.nome ?? id;
}

export function iconeFerramenta(id: string): string {
  return CATALOGO[id]?.icone ?? "puzzle";
}

export function descricaoFerramenta(f: FerramentaView): string {
  return CATALOGO[f.id]?.descricao ?? f.descricao;
}

export function resumoPasso(p: PassoRascunho | PassoView): string {
  const c = CATALOGO[p.ferramenta];
  return c ? c.resumo(p.argumentos ?? {}) : p.ferramenta;
}

/** Propriedade própria só: ferramenta, chave e valor vêm de propostas, e `constructor` não é um rótulo. */
const proprio = <T>(
  obj: Record<string, T> | undefined,
  chave: string,
): T | undefined => (obj && Object.hasOwn(obj, chave) ? obj[chave] : undefined);

/**
 * Uma linha "Rótulo: valor" por argumento, para o dono ler antes de aprovar. Não omite nem trunca.
 * Quebra de linha dentro de um valor vira " ↵ ", para não parecer outra linha.
 */
export function detalhesPasso(p: PassoView): string[] {
  const cat = Object.hasOwn(CATALOGO, p.ferramenta)
    ? CATALOGO[p.ferramenta]
    : undefined;
  return Object.entries(p.argumentos ?? {}).map(([chave, valor]) => {
    const rotulo =
      proprio(cat?.rotulos, chave) ?? proprio(ROTULO_PADRAO, chave) ?? chave;
    let texto: string;
    if (typeof valor !== "string")
      texto = JSON.stringify(valor) ?? String(valor);
    else if (chave === "acao") texto = proprio(cat?.acoes, valor) ?? valor;
    else texto = valor;
    return `${rotulo}: ${texto}`.replace(/[\r\n\u2028\u2029]+/g, " ↵ ");
  });
}

/** O selo de risco de um passo, lido do registro; vazio quando o risco é baixo. */
export function seloRisco(risco: Risco | null | undefined): string {
  if (risco === "high") return "pede clique na hora";
  if (risco === "medium") return "pede clique na primeira vez";
  return "";
}

/** Os cartões da grade "Adicionar passo": só as ferramentas que o registro tem hoje, em ordem de nome. */
export function ferramentasDisponiveis(
  ferramentas: FerramentaView[],
): FerramentaView[] {
  return [...ferramentas].sort((a, b) =>
    nomeFerramenta(a.id).localeCompare(nomeFerramenta(b.id), "pt-BR"),
  );
}

// ── Formulário gerado do schema ───────────────────────────────────────────────

export type TipoCampo =
  | "slider"
  | "opcoes"
  | "texto"
  | "interruptor"
  | "numero"
  | "lista_numeros";

export interface Campo {
  chave: string;
  rotulo: string;
  tipo: TipoCampo;
  obrigatorio: boolean;
  min?: number;
  max?: number;
  maxLength?: number;
  opcoes?: [string, string][];
}

interface Esquema {
  properties?: Record<string, Record<string, unknown>>;
  required?: string[];
}

const ROTULO_PADRAO: Record<string, string> = {
  acao: "O que fazer",
  nivel: "Nível",
  nome: "Nome",
  alvo: "Número",
  alvos: "Números, separados por vírgula",
};

/** Os campos do schema, na ordem dele. `acao` vem sempre primeiro. */
export function camposDe(ferramenta: string, esquema: unknown): Campo[] {
  const e = (esquema ?? {}) as Esquema;
  const props = e.properties ?? {};
  const obrig = new Set(e.required ?? []);
  const cat = CATALOGO[ferramenta];
  const campos: Campo[] = [];
  for (const [chave, def] of Object.entries(props)) {
    const rotulo = cat?.rotulos?.[chave] ?? ROTULO_PADRAO[chave] ?? chave;
    const base = { chave, rotulo, obrigatorio: obrig.has(chave) };
    const tipo = def.type;
    if (Array.isArray(def.enum)) {
      let valores = (def.enum as unknown[]).map(String);
      const acoes = cat?.acoes;
      if (chave === "acao" && acoes)
        valores = valores.filter((v) => v in acoes);
      campos.push({
        ...base,
        tipo: "opcoes",
        opcoes: valores.map((v) => [v, cat?.acoes?.[v] ?? v]),
      });
    } else if (tipo === "integer" || tipo === "number") {
      const min = typeof def.minimum === "number" ? def.minimum : undefined;
      const max = typeof def.maximum === "number" ? def.maximum : undefined;
      // Porcentagem (0 a 100) vira slider; outros números, campo numérico.
      campos.push({
        ...base,
        tipo: min === 0 && max === 100 ? "slider" : "numero",
        min,
        max,
      });
    } else if (tipo === "boolean") {
      campos.push({ ...base, tipo: "interruptor" });
    } else if (tipo === "array") {
      campos.push({ ...base, tipo: "lista_numeros" });
    } else {
      campos.push({
        ...base,
        tipo: "texto",
        maxLength:
          typeof def.maxLength === "number" ? def.maxLength : undefined,
      });
    }
  }
  campos.sort(
    (a, b) => Number(b.chave === "acao") - Number(a.chave === "acao"),
  );
  return campos;
}

/** Os campos que valem para os argumentos de agora (a ação escolhida decide quais aparecem). */
export function camposVisiveis(
  ferramenta: string,
  esquema: unknown,
  argumentos: Record<string, unknown>,
): Campo[] {
  const cat = CATALOGO[ferramenta];
  const todos = camposDe(ferramenta, esquema);
  const usados = cat?.usa?.[String(argumentos.acao)];
  if (!usados) return todos;
  // O que a ação usa é obrigatório para ela, mesmo que o schema só exija `acao`.
  return todos
    .filter((c) => c.chave === "acao" || usados.includes(c.chave))
    .map((c) => (usados.includes(c.chave) ? { ...c, obrigatorio: true } : c));
}

/** O valor de partida de um campo: o padrão do catálogo ou o neutro do tipo. */
export function valorInicial(ferramenta: string, c: Campo): unknown {
  const padrao = CATALOGO[ferramenta]?.padrao?.[c.chave];
  if (padrao !== undefined) return padrao;
  if (c.tipo === "opcoes") return c.opcoes?.[0]?.[0] ?? "";
  if (c.tipo === "slider" || c.tipo === "numero") return c.min ?? 0;
  if (c.tipo === "interruptor") return false;
  if (c.tipo === "lista_numeros") return [];
  return "";
}

/** Argumentos de partida de um passo novo. */
export function argumentosIniciais(
  ferramenta: string,
  esquema: unknown,
): Record<string, unknown> {
  const args: Record<string, unknown> = {
    ...(CATALOGO[ferramenta]?.padrao ?? {}),
  };
  for (const c of camposVisiveis(ferramenta, esquema, args)) {
    if (c.obrigatorio && !(c.chave in args))
      args[c.chave] = valorInicial(ferramenta, c);
  }
  return args;
}

/** Só o que o formulário mostra e tem valor: é isto que vai para o Rust (o mesmo que o JSON equivalente). */
export function argumentosLimpos(
  ferramenta: string,
  esquema: unknown,
  argumentos: Record<string, unknown>,
): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const c of camposVisiveis(ferramenta, esquema, argumentos)) {
    const v = argumentos[c.chave];
    if (v === undefined || v === null) continue;
    if (c.tipo === "texto" && txt(v) === "") continue;
    if (c.tipo === "lista_numeros" && (!Array.isArray(v) || v.length === 0))
      continue;
    out[c.chave] = c.tipo === "texto" ? txt(v) : v;
  }
  return out;
}

/** "3, 5" vira [3, 5]; o que não é número inteiro some. */
export function lerNumeros(texto: string): number[] {
  return texto
    .split(/[\s,;]+/)
    .filter((p) => /^\d+$/.test(p))
    .map(Number);
}

// ── Quando ────────────────────────────────────────────────────────────────────

const partesHora = (hora: string): [number, number] | null => {
  const m = /^(\d{1,2}):(\d{2})$/.exec(hora);
  if (!m) return null;
  const h = Number(m[1]);
  const min = Number(m[2]);
  return h <= 23 && min <= 59 ? [h, min] : null;
};

const dataBr = (iso: string): string =>
  /^\d{4}-\d{2}-\d{2}$/.test(iso) ? iso.split("-").reverse().join("/") : iso;

/** O horário no formato que o backend já usa (`Horario`); `null` quando a rotina não tem horário. */
export function horarioDe(d: Rascunho): Horario | null {
  if (d.quando === "nenhum" || d.quando === "vigia") return null;
  const p = partesHora(d.hora);
  if (!p) return null;
  const [hora, minuto] = p;
  if (d.quando === "uma_vez")
    return { hora, minuto, ate: null, em: d.data } as Horario;
  const h: Horario = { hora, minuto, ate: d.ate || null };
  if (d.quando === "semana")
    return { ...h, dias: [...d.dias].sort((a, b) => a - b) } as Horario;
  return h;
}

export function descreverQuando(d: Rascunho, vigiaNome?: string): string {
  const hora = partesHora(d.hora) ? d.hora : "--:--";
  const ate =
    d.ate && (d.quando === "dia" || d.quando === "semana")
      ? ` (até ${dataBr(d.ate)})`
      : "";
  switch (d.quando) {
    case "dia":
      return `Todo dia às ${hora}${ate}`;
    case "semana":
      return d.dias.length === 0
        ? `Dias da semana às ${hora}`
        : `${listaDias(d.dias)} às ${hora}${ate}`;
    case "uma_vez":
      return d.data
        ? `Uma vez, em ${dataBr(d.data)} às ${hora}`
        : `Uma vez, às ${hora}`;
    case "vigia":
      return vigiaNome
        ? `Quando o vigia “${vigiaNome}” avisar`
        : "Quando um vigia avisar";
    default:
      return "Só quando você pedir";
  }
}

function listaDias(dias: number[]): string {
  const nomes = [...dias]
    .sort((a, b) => a - b)
    .map((i) => DIAS_CURTOS[i] ?? "?");
  const cap = nomes.map((n, i) =>
    i === 0 ? n[0].toUpperCase() + n.slice(1) : n,
  );
  return cap.length <= 1
    ? cap.join("")
    : `${cap.slice(0, -1).join(", ")} e ${cap[cap.length - 1]}`;
}

/** A prévia de uma linha: "Todo dia às 08:00: abrir Outlook, volume em 30%". */
export function previa(d: Rascunho, vigiaNome?: string): string {
  const quando = descreverQuando(d, vigiaNome);
  const passos = d.passos.map(resumoPasso);
  return passos.length === 0
    ? `${quando}: nenhum passo ainda`
    : `${quando}: ${passos.join(", ")}`;
}

// ── Passos: reordenar e remover ───────────────────────────────────────────────

export function moverPasso<T>(passos: T[], de: number, delta: -1 | 1): T[] {
  const para = de + delta;
  if (de < 0 || de >= passos.length || para < 0 || para >= passos.length)
    return passos;
  const novo = [...passos];
  [novo[de], novo[para]] = [novo[para], novo[de]];
  return novo;
}

export function removerPasso<T>(passos: T[], i: number): T[] {
  return passos.filter((_, j) => j !== i);
}

// ── Do rascunho para a Entrada (e de volta) ───────────────────────────────────

export type ErroRascunhoCampo =
  | { tipo: "nome" }
  | { tipo: "passos" }
  | { tipo: "hora" }
  | { tipo: "dias" }
  | { tipo: "data" }
  | { tipo: "vigia" }
  | { tipo: "passo"; indice: number; chave?: string };

export interface ErroRascunho {
  mensagem: string;
  campo: ErroRascunhoCampo;
}

/** Valida o rascunho retornando também o campo com erro para foco e `aria-invalid`. */
export function validarRascunhoDetalhado(
  d: Rascunho,
  ferramentas: FerramentaView[],
  maxPassos: number,
): ErroRascunho | null {
  if (d.nome.trim() === "")
    return { mensagem: "Dê um nome à rotina.", campo: { tipo: "nome" } };
  if (d.passos.length === 0)
    return {
      mensagem: "Adicione pelo menos um passo.",
      campo: { tipo: "passos" },
    };
  if (d.passos.length > maxPassos)
    return {
      mensagem: `A rotina pode ter no máximo ${maxPassos} passos.`,
      campo: { tipo: "passos" },
    };
  if (d.quando === "dia" || d.quando === "semana" || d.quando === "uma_vez") {
    if (!partesHora(d.hora))
      return { mensagem: "Escolha o horário.", campo: { tipo: "hora" } };
  }
  if (d.quando === "semana" && d.dias.length === 0)
    return {
      mensagem: "Escolha pelo menos um dia da semana.",
      campo: { tipo: "dias" },
    };
  if (d.quando === "uma_vez" && !/^\d{4}-\d{2}-\d{2}$/.test(d.data))
    return { mensagem: "Escolha a data.", campo: { tipo: "data" } };
  if (d.quando === "vigia" && d.vigia === "")
    return { mensagem: "Escolha o vigia.", campo: { tipo: "vigia" } };
  for (const [i, p] of d.passos.entries()) {
    const f = ferramentas.find((x) => x.id === p.ferramenta);
    if (!f)
      return {
        mensagem: `Passo ${i + 1}: a ferramenta “${nomeFerramenta(p.ferramenta)}” não está disponível.`,
        campo: { tipo: "passo", indice: i },
      };
    for (const c of camposVisiveis(p.ferramenta, f.esquema, p.argumentos)) {
      if (!c.obrigatorio) continue;
      const v = p.argumentos[c.chave];
      if (
        (c.tipo === "texto" && txt(v) === "") ||
        (c.tipo === "lista_numeros" && (!Array.isArray(v) || v.length === 0))
      ) {
        return {
          mensagem: `Passo ${i + 1} (${nomeFerramenta(p.ferramenta)}): preencha “${c.rotulo}”.`,
          campo: { tipo: "passo", indice: i, chave: c.chave },
        };
      }
    }
  }
  return null;
}

/** Valida o rascunho antes de enviar. O Rust valida de novo (nome, schema, limites); isto só poupa a ida. */
export function validarRascunho(
  d: Rascunho,
  ferramentas: FerramentaView[],
  maxPassos: number,
): string | null {
  return validarRascunhoDetalhado(d, ferramentas, maxPassos)?.mensagem ?? null;
}

/** O mesmo payload que o editor de JSON enviava: `{ id, nome, passos, horario, vigia }`. */
export function montarEntrada(
  d: Rascunho,
  ferramentas: FerramentaView[],
): Entrada {
  return {
    id: d.id,
    nome: d.nome,
    passos: d.passos.map((p) => ({
      ferramenta: p.ferramenta,
      argumentos: argumentosLimpos(
        p.ferramenta,
        ferramentas.find((f) => f.id === p.ferramenta)?.esquema,
        p.argumentos,
      ),
    })),
    horario: horarioDe(d),
    vigia: d.vigia || null,
  };
}

const doisDigitos = (n: number) => String(n).padStart(2, "0");

/** Abre uma rotina salva no construtor. */
export function rascunhoDe(r: RotinaView): Rascunho {
  return rascunhoDeDados(r.id, r.nome, r.passos, r.horario, r.vigia);
}

/** Converte um rascunho `ready` vindo da leitura por frase em `Rascunho` editável (sem salvar). */
export function rascunhoDeFrase(r: RascunhoFrase): Rascunho {
  return rascunhoDeDados(
    null,
    r.nome,
    r.passos,
    r.horario ?? null,
    r.vigia ?? null,
  );
}

function rascunhoDeDados(
  id: string | null,
  nome: string,
  passos: { ferramenta: string; argumentos?: Record<string, unknown> }[],
  horario: Horario | null,
  vigia: string | null,
): Rascunho {
  const base: Rascunho = {
    ...rascunhoVazio(),
    id,
    nome,
    vigia: vigia ?? "",
    passos: passos.map((p) => ({
      ferramenta: p.ferramenta,
      argumentos: { ...(p.argumentos ?? {}) },
    })),
  };
  const h = horario;
  if (h) {
    base.hora = `${doisDigitos(h.hora)}:${doisDigitos(h.minuto)}`;
    base.ate = h.ate ?? "";
    if (h.em) {
      base.quando = "uma_vez";
      base.data = h.em;
    } else if (h.dias && h.dias.length > 0) {
      base.quando = "semana";
      base.dias = [...h.dias];
    } else {
      base.quando = "dia";
    }
  } else if (vigia) {
    base.quando = "vigia";
  }
  return base;
}

/** Trocar o "quando" limpa o que só valia para o anterior (o vigia só vale em "vigia"). */
export function escolherQuando(d: Rascunho, quando: Quando): Rascunho {
  const novo: Rascunho = { ...d, quando };
  if (quando !== "vigia") novo.vigia = "";
  if (
    quando === "dia" ||
    quando === "uma_vez" ||
    quando === "vigia" ||
    quando === "nenhum"
  )
    novo.dias = [];
  if (quando === "uma_vez" || quando === "vigia" || quando === "nenhum")
    novo.ate = "";
  if (quando !== "uma_vez") novo.data = "";
  return novo;
}

export function alternarDia(d: Rascunho, dia: number): Rascunho {
  const dias = d.dias.includes(dia)
    ? d.dias.filter((x) => x !== dia)
    : [...d.dias, dia].sort((a, b) => a - b);
  return { ...d, dias };
}

// ── Modelos prontos ───────────────────────────────────────────────────────────

export interface Modelo {
  id: string;
  nome: string;
  descricao: string;
  quando: Quando;
  hora?: string;
  dias?: number[];
  passos: PassoRascunho[];
}

export const MODELOS: Modelo[] = [
  {
    id: "modo-foco",
    nome: "Modo foco",
    descricao: "Volume baixo e tela mais escura.",
    quando: "nenhum",
    passos: [
      {
        ferramenta: "audio",
        argumentos: { acao: "definir_volume", nivel: 20 },
      },
      { ferramenta: "brilho", argumentos: { nivel: 40 } },
    ],
  },
  {
    id: "fim-do-dia",
    nome: "Fim do dia",
    descricao: "De segunda a sexta, silencia o som e bloqueia a tela.",
    quando: "semana",
    hora: "18:00",
    dias: [0, 1, 2, 3, 4],
    passos: [
      { ferramenta: "audio", argumentos: { acao: "silenciar" } },
      { ferramenta: "bloquear_tela", argumentos: {} },
    ],
  },
  {
    id: "boa-noite",
    nome: "Boa noite",
    descricao: "Todo dia, baixa o brilho e o volume.",
    quando: "dia",
    hora: "22:00",
    passos: [
      { ferramenta: "brilho", argumentos: { nivel: 20 } },
      {
        ferramenta: "audio",
        argumentos: { acao: "definir_volume", nivel: 10 },
      },
    ],
  },
  {
    id: "pausar-midia",
    nome: "Pausar a mídia",
    descricao: "Pausa o que estiver tocando.",
    quando: "nenhum",
    passos: [{ ferramenta: "midia", argumentos: { acao: "pausar" } }],
  },
];

/** Os modelos cujas ferramentas existem no registro de hoje. */
export function modelosDisponiveis(ferramentas: FerramentaView[]): Modelo[] {
  const ids = new Set(ferramentas.map((f) => f.id));
  return MODELOS.filter((m) => m.passos.every((p) => ids.has(p.ferramenta)));
}

/** Preenche o construtor com um modelo. Nada é salvo: o dono revisa e salva. */
export function aplicarModelo(m: Modelo): Rascunho {
  return {
    ...rascunhoVazio(),
    nome: m.nome,
    quando: m.quando,
    hora: m.hora ?? "08:00",
    dias: [...(m.dias ?? [])],
    passos: m.passos.map((p) => ({
      ferramenta: p.ferramenta,
      argumentos: { ...p.argumentos },
    })),
  };
}
