// O bom dia na ilha (fala 1 da spec docs/superpowers/specs/2026-12-12-lumen-proativo.md). Como o resumo de
// segunda (recap/recap.ts): sai uma vez por dia, do horário escolhido até o meio-dia, na abertura, ao
// acordar a ilha ou pelo heartbeat "falas-tick" do vigia (para disparar no horário configurado mesmo sem o
// usuário encostar na ilha). O dia em que ele saiu fica no armazenamento da janela da ilha.

import type { PageId } from "../hub/shell";
import { LUMEN_WINDOWS } from "../i18n/runtime";
import {
  emSilencioOs,
  emSilencioProativo,
  estaBloqueada,
  ilhaQuieta,
} from "../island/atencao";
import {
  balancoSemanalDevido,
  calcularBalancoSemanal,
  semanaDoBalanco,
} from "./balanco-semanal";
import { registerFalaLeaveHandler } from "./bom-dia-slot";
import { Bridge, IS_TAURI, TasksBridge } from "./bridge";
import { dayKey } from "./calendar";
import { EsperandoVoceBridge, isActionPending } from "./esperando-voce";
import {
  type Adiamento,
  adiadas,
  agoraEmPalavras,
  type BomDiaPreparedAction,
  type BriefingModo,
  type BriefingSintese,
  bomDia,
  bomDiaDevido,
  type ContagemDoDia,
  type Cutucada,
  calada,
  calar,
  chaveCaladaInstrucao,
  contarCutucada,
  cutucadaCompromisso,
  cutucadaConversa,
  depoisDaTentativa,
  type Fala,
  type FalaInstrucaoResultado,
  type FalaKind,
  type FalaSilenciavel,
  type FecharDiaContexto,
  falaBalancoSemanal,
  falaDaInstrucao,
  fecharDia,
  fecharDiaDevido,
  instrucoesDevidas,
  isFalaSilenciavel,
  MAX_BRIEFING_ACTIONS,
  planoDeAdiar,
  podeCutucar,
  podeFalar,
  type RetratoEntrada,
  recorrentesDeHoje,
  retratoDoDia,
  semLeituraDeTarefas,
  type TentativaInstrucao,
  textoParaFalar,
} from "./falas";
import { FlowBridge } from "./flow";
import { IlhaInfo } from "./ilha-info";
import type { IslandViewName } from "./layout";
import { MAIL_ID, type MailCardData } from "./mail";
import { mailCards, PainelBridge, unreadMails, whatsappCards } from "./painel";
import { popAllowed } from "./quiet-app";
import { clampSnoozeMs, DEFAULT_SNOOZE_MS } from "./snooze";
import { State } from "./state";
import type { RolloverSnapshot, TodoItem } from "./tasks";

export interface FalaHost {
  /** Abre a vista; `false` quando o perfil "só avisos importantes" barrou a abertura. */
  alert(view: IslandViewName): boolean;
}

/**
 * Resultado de uma tentativa de cutucada:
 * - `"shown"`: abriu a fala;
 * - `"muted"`: categoria calada em `falaCaladas` ("Menos disso") — silêncio total, sem aviso curto;
 * - `"fallback"`: teto diário atingido, ilha ocupada, perfil "só avisos importantes" ou cutucadas desligadas — permite o aviso curto.
 */
export type CutucadaOutcome = "shown" | "muted" | "fallback";

const LAST_KEY = "lumen.falas.bomDia.ultimoDia";
const LAST_CLOSE_KEY = "lumen.falas.fecharDia.ultimoDia";
const LAST_BALANCO_KEY = "lumen.falas.balancoSemanal.ultimaSemana";
const COUNT_KEY = "lumen.falas.cutucadas";
const INSTRUCOES_KEY = "lumen.falas.instrucoes.ultimas";
const TENTATIVAS_KEY = "lumen.falas.instrucoes.tentativas";
const ADIADAS_KEY = "lumen.falas.adiadas";

/** Entrada opaca persistida em localStorage para falas adiadas (zero texto pessoal). */
interface AdiadaPersistida {
  kind: FalaSilenciavel;
  targetHash: string | null;
  untilMs: number;
  day: string;
}

function readAdiadasPersistidas(): AdiadaPersistida[] {
  try {
    const raw = JSON.parse(localStorage.getItem(ADIADAS_KEY) ?? "[]");
    if (!Array.isArray(raw)) return [];
    const out: AdiadaPersistida[] = [];
    for (const item of raw) {
      if (
        item &&
        typeof item === "object" &&
        typeof item.kind === "string" &&
        isFalaSilenciavel(item.kind as FalaKind) &&
        (item.targetHash === null || typeof item.targetHash === "string") &&
        typeof item.untilMs === "number" &&
        Number.isFinite(item.untilMs) &&
        typeof item.day === "string"
      ) {
        out.push({
          kind: item.kind as FalaSilenciavel,
          targetHash: item.targetHash,
          untilMs: item.untilMs,
          day: item.day,
        });
      }
    }
    return out;
  } catch {
    return [];
  }
}

function writeAdiadasPersistidas(entries: AdiadaPersistida[]) {
  try {
    if (entries.length === 0) {
      localStorage.removeItem(ADIADAS_KEY);
      return;
    }
    const opaque = entries.map((e) => ({
      kind: e.kind,
      targetHash: e.targetHash,
      untilMs: e.untilMs,
      day: e.day,
    }));
    localStorage.setItem(ADIADAS_KEY, JSON.stringify(opaque));
  } catch {
    // Sem armazenamento: o adiamento continua valendo nesta sessão em memória.
  }
}

/** O dia em que cada checagem rodou pela última vez (id → aaaa-mm-dd). */
function ultimasInstrucoes(): Record<string, string> {
  try {
    const raw = JSON.parse(localStorage.getItem(INSTRUCOES_KEY) ?? "{}");
    return raw && typeof raw === "object" ? raw : {};
  } catch {
    return {};
  }
}

/** Tentativas que o armazenamento não aceitou: valem nesta sessão, para o mesmo disparo não chamar de novo. */
const tentativasSemArmazenamento: Record<string, TentativaInstrucao> = {};

/** As tentativas de hoje que esperam a vez (id → tentativa): as gravadas e as que só valem nesta sessão. */
function tentativasInstrucoes(): Record<string, TentativaInstrucao> {
  let gravadas: Record<string, TentativaInstrucao> = {};
  try {
    const raw = JSON.parse(localStorage.getItem(TENTATIVAS_KEY) ?? "{}");
    gravadas = raw && typeof raw === "object" ? raw : {};
  } catch {
    // Sem armazenamento: só valem as desta sessão.
  }
  return { ...gravadas, ...tentativasSemArmazenamento };
}

function guardarTentativa(id: string, t: TentativaInstrucao | null) {
  try {
    const todas = tentativasInstrucoes();
    if (t) todas[id] = t;
    else delete todas[id];
    localStorage.setItem(TENTATIVAS_KEY, JSON.stringify(todas));
    delete tentativasSemArmazenamento[id];
  } catch {
    // Sem armazenamento: a tentativa vale nesta sessão, como se estivesse gravada; o disparo não chama de novo.
    if (t) tentativasSemArmazenamento[id] = t;
    else delete tentativasSemArmazenamento[id];
  }
}

function marcarInstrucao(id: string, dia: string) {
  try {
    localStorage.setItem(
      INSTRUCOES_KEY,
      JSON.stringify({ ...ultimasInstrucoes(), [id]: dia }),
    );
  } catch {
    // Sem armazenamento: o teto diário do Rust continua valendo.
  }
}
/** As vistas que a fala pode substituir; qualquer outra é o dono ocupado com algo. */
const QUIET_VIEWS: ReadonlySet<IslandViewName> = new Set([
  "overview",
  "empty",
  "greeting",
]);
/** O mesmo 1,5 s do resumo de segunda: nunca cai em cima do que a acordou. */
const SHOW_DELAY_MS = 1500;

function lastDay(key = LAST_KEY): string {
  try {
    return localStorage.getItem(key) ?? "";
  } catch {
    return "";
  }
}

function markDay(day: string, key = LAST_KEY) {
  try {
    localStorage.setItem(key, day);
  } catch {
    // Sem armazenamento: o pior caso é repetir a fala na próxima volta.
  }
}

function readCount(): ContagemDoDia | null {
  try {
    const raw = JSON.parse(localStorage.getItem(COUNT_KEY) ?? "null");
    return raw && typeof raw.day === "string" && typeof raw.n === "number"
      ? raw
      : null;
  } catch {
    return null;
  }
}

function writeCount(c: ContagemDoDia) {
  try {
    localStorage.setItem(COUNT_KEY, JSON.stringify(c));
  } catch {
    // Sem armazenamento: o teto do dia só deixa de valer até a próxima abertura.
  }
}

class FalasController {
  /** A fala na tela (a vista "fala" lê daqui). */
  current: Fala | null = null;
  version = 0;
  private checking = false;
  private runPromise: Promise<void> | null = null;
  private pendingRun: { host: FalaHost; now?: Date } | null = null;
  /** Fala silenciável aberta aguardando resultado único (evita duplicidade ao sair). */
  private pendenteResultado: FalaSilenciavel | null = null;
  /** Alvo opaco (ex.: id de instrução) da fala aberta, quando houver. */
  private pendenteTargetHash: string | null = null;
  /** Falas adiadas pelo botão "Depois" nesta sessão (zero texto pessoal em localStorage). */
  private adiadasEmMemoria: {
    fala: Fala & { kind: FalaSilenciavel };
    targetHash: string | null;
    untilMs: number;
    day: string;
  }[] = [];

  /**
   * Executa adiadas vencidas, bom-dia, fechar-dia e checagens com IA em série (sem disputarem a trava
   * `checking`), coalescendo disparos sobrepostos em uma única passada seguinte.
   */
  async runChecks(host: FalaHost, now?: Date): Promise<void> {
    if (!LUMEN_WINDOWS || State.paused) return;
    if (this.runPromise) {
      this.pendingRun = { host, now };
      return this.runPromise;
    }
    this.runPromise = (async () => {
      let next: { host: FalaHost; now?: Date } | null = { host, now };
      try {
        while (next) {
          const current = next;
          next = null;
          if (!LUMEN_WINDOWS || State.paused) break;
          const ts = current.now ?? new Date();
          await this.checkAdiadas(current.host, ts);
          await this.checkBomDia(current.host, ts);
          await this.checkFecharDia(current.host, ts);
          await this.checkBalancoSemanal(current.host, ts);
          await this.checkInstrucoes(current.host, ts);
          if (this.pendingRun) {
            next = this.pendingRun;
            this.pendingRun = null;
          }
        }
      } finally {
        this.runPromise = null;
        this.pendingRun = null;
      }
    })();
    return this.runPromise;
  }

  /**
   * Reavalia falas adiadas pelo botão "Depois" nos ciclos já existentes (abertura, despertar,
   * saída do silêncio ou heartbeat `falas-tick`), sem nenhum timer novo. Combina memória da
   * sessão e entradas opacas persistidas (re-hidratando após reinício). Se o motivo já foi
   * resolvido ou o dia alvo passou, descarta automaticamente.
   */
  async checkAdiadas(host: FalaHost, now = new Date()): Promise<void> {
    if (!LUMEN_WINDOWS || State.paused) return;
    const hoje = dayKey(now);
    const nowMs = now.getTime();
    const caladas = State.settings.falaCaladas;

    const persistidas = readAdiadasPersistidas();
    if (this.adiadasEmMemoria.length === 0 && persistidas.length === 0) return;

    const entryValid = (
      kind: FalaSilenciavel,
      _targetHash: string | null,
      day: string,
    ): boolean => {
      if (day < hoje) return false;
      if (calada(caladas, kind, nowMs)) return false;
      return true;
    };

    // Remove entradas vencidas de dias anteriores ou já silenciadas.
    this.adiadasEmMemoria = this.adiadasEmMemoria.filter((item) =>
      entryValid(item.fala.kind, item.targetHash, item.day),
    );
    const persistidasValidas = persistidas.filter((item) =>
      entryValid(item.kind, item.targetHash, item.day),
    );
    if (persistidasValidas.length !== persistidas.length) {
      writeAdiadasPersistidas(persistidasValidas);
    }

    // Constrói fila unificada (memória tem o objeto pronto; persistência cobre pós-reinício).
    const fila: {
      kind: FalaSilenciavel;
      targetHash: string | null;
      untilMs: number;
      day: string;
      fala?: Fala & { kind: FalaSilenciavel };
    }[] = this.adiadasEmMemoria.map((m) => ({
      kind: m.fala.kind,
      targetHash: m.targetHash,
      untilMs: m.untilMs,
      day: m.day,
      fala: m.fala,
    }));
    for (const p of persistidasValidas) {
      const exists = fila.some(
        (f) => f.kind === p.kind && f.targetHash === p.targetHash,
      );
      if (!exists) fila.push({ ...p });
    }

    const vencidas = fila
      .filter((entry) => entry.untilMs <= nowMs)
      .sort((a, b) => a.untilMs - b.untilMs);
    if (vencidas.length === 0) return;
    if (this.checking || !IS_TAURI || !this.quiet()) return;

    const removerAdiada = (
      kind: FalaSilenciavel,
      targetHash: string | null,
    ) => {
      this.adiadasEmMemoria = this.adiadasEmMemoria.filter(
        (m) => !(m.fala.kind === kind && m.targetHash === targetHash),
      );
      const rest = readAdiadasPersistidas().filter(
        (p) => !(p.kind === kind && p.targetHash === targetHash),
      );
      writeAdiadasPersistidas(rest);
    };

    this.checking = true;
    try {
      if (await this.emSilencioOs()) return;
      if (!this.quiet()) return;

      for (const item of vencidas) {
        if (!this.quiet()) return;
        let falaParaMostrar: Fala | null = null;
        if (item.fala) {
          const aindaValida = await this.adiadaAindaValida(item.fala, now);
          if (!aindaValida) {
            removerAdiada(item.kind, item.targetHash);
            continue;
          }
          falaParaMostrar = item.fala;
        } else {
          falaParaMostrar = await this.reidratarAdiada(item, now);
          if (!falaParaMostrar) {
            removerAdiada(item.kind, item.targetHash);
            continue;
          }
        }
        if (await this.emSilencio(item.kind)) continue;
        if (!this.quiet()) return;
        if (!this.show(host, falaParaMostrar)) return;
        removerAdiada(item.kind, item.targetHash);
        break;
      }
    } finally {
      this.checking = false;
    }
  }

  /** Re-hidrata uma fala adiada persistida apenas com metadados opacos a partir do estado vivo. */
  private async reidratarAdiada(
    item: AdiadaPersistida,
    now: Date,
  ): Promise<Fala | null> {
    if (item.kind === "fecharDia") {
      const contexto = await this.lerContextoFecharDia();
      if (!contexto) return null;
      return fecharDia(contexto.tasks, now, contexto.ctx);
    }
    if (item.kind === "balancoSemanal") {
      const [snap, board] = await Promise.all([
        TasksBridge.state(),
        PainelBridge.board(),
      ]);
      if (!snap && !board.ok) return null;
      const resumo = calcularBalancoSemanal({
        tasks: snap?.items ?? [],
        cards: board.ok ? board.value.cards : [],
        events:
          IlhaInfo.loaded && IlhaInfo.sources.some((src) => src.state === "ok")
            ? IlhaInfo.events
            : null,
        now,
      });
      return falaBalancoSemanal(resumo);
    }
    if (item.kind === "conversa") {
      const board = await PainelBridge.board();
      if (!board.ok) return null;
      const esperando = whatsappCards(board.value).filter(
        (c) => c.column === "precisa",
      ).length;
      return esperando > 0 ? cutucadaConversa(esperando) : null;
    }
    if (item.kind === "bomDia") {
      const dia = await this.lerDia(now);
      return bomDia({
        now,
        events: dia.events,
        tasks: dia.tasks,
        waiting: dia.waiting,
        waitingOther: dia.waitingOther,
        promises: dia.promises,
        unreadMail: dia.mails ? dia.mails.length : null,
        showNames: State.settings.falaNomes ?? false,
        semLeitura: dia.semLeitura,
        preparedAction: dia.preparedAction,
        preparedActions: dia.preparedActions,
        memoriaNotas: dia.memoriaNotas,
      });
    }
    if (item.kind === "compromisso") {
      if (!IlhaInfo.loaded) await IlhaInfo.refresh();
      const nowMs = now.getTime();
      const upcoming = IlhaInfo.events.find(
        (e) => e.startMs > nowMs && e.startMs - nowMs <= 30 * 60_000,
      );
      return upcoming ? cutucadaCompromisso(upcoming, nowMs) : null;
    }
    if (item.kind === "instrucao" && item.targetHash) {
      const inst = (State.settings.falaInstrucoes ?? []).find(
        (i) => i.id === item.targetHash && i.ligada,
      );
      if (!inst) return null;
      try {
        const dia = await this.lerDia(now);
        const contexto = retratoDoDia({
          now,
          events: dia.events,
          tasks: dia.tasks,
          waiting: dia.waiting,
          waitingOther: dia.waitingOther,
          promises: dia.promises,
          mailCards: dia.mailCards,
          mails: dia.mails,
          notes: dia.notes,
          semLeitura: dia.semLeitura,
        });
        const r = await Bridge.falaInstrucao(
          inst.id,
          contexto,
          dayKey(now),
          agoraEmPalavras(now),
        );
        if (r?.fim !== "avisou" || !r.texto) return null;
        return falaDaInstrucao(r.texto, inst.id, {
          acao: r.acao,
          actionId: r.actionId,
          decisionToken: r.decisionToken,
        });
      } catch {
        return null;
      }
    }
    return null;
  }

  private async adiadaAindaValida(
    fala: Fala & { kind: FalaSilenciavel },
    now: Date,
  ): Promise<boolean> {
    if (fala.kind === "fecharDia") {
      const contexto = await this.lerContextoFecharDia();
      if (!contexto) return false;
      return fecharDia(contexto.tasks, now, contexto.ctx) !== null;
    }
    if (fala.kind === "conversa") {
      const board = await PainelBridge.board();
      if (!board.ok) return true;
      return whatsappCards(board.value).some((c) => c.column === "precisa");
    }
    return true;
  }

  /** Confere bom-dia, fechar-dia e checagens agendadas com IA em série. */
  checkAgendadas(host: FalaHost, now?: Date) {
    void this.runChecks(host, now);
  }

  async checkBomDia(host: FalaHost, now = new Date()) {
    const s = State.settings;
    // O relógio primeiro: no resto do dia é só isto que roda. O bom dia é do Lumen (o Coucou não tem).
    if (
      !LUMEN_WINDOWS ||
      this.checking ||
      !IS_TAURI ||
      !(s.falaBomDia ?? true) ||
      calada(s.falaCaladas, "bomDia", now.getTime()) ||
      !bomDiaDevido(now, lastDay(), s.falaBomDiaHora) ||
      !this.quiet()
    )
      return;
    this.checking = true;
    try {
      // O silêncio do dono (22h às 7h por padrão, ou o que ele escolheu) e o silêncio do Windows:
      // quem fica de fora tenta de novo no próximo momento; o dia só é marcado quando a fala aparece.
      if (await this.emSilencio("bomDia")) return;
      if (await this.emSilencioOs()) return;
      const day = dayKey(now);
      const dia = await this.lerDia(now);
      const sintese = await this.sintetizarBriefing(
        "morning",
        {
          now,
          events: dia.events,
          tasks: dia.tasks,
          waiting: dia.waiting,
          waitingOther: dia.waitingOther,
          promises: dia.promises,
          mailCards: dia.mailCards,
          mails: dia.mails,
          notes: dia.notes,
          semLeitura: dia.semLeitura,
          memoriaNotas: dia.memoriaNotas,
        },
        now,
      );
      const fala = bomDia({
        now,
        events: dia.events,
        tasks: dia.tasks,
        waiting: dia.waiting,
        waitingOther: dia.waitingOther,
        promises: dia.promises,
        unreadMail: dia.mails ? dia.mails.length : null,
        showNames: s.falaNomes ?? false,
        semLeitura: dia.semLeitura,
        preparedAction: dia.preparedAction,
        preparedActions: dia.preparedActions,
        sintese,
        memoriaNotas: dia.memoriaNotas,
      });
      // Nenhuma fonte respondeu: não há o que dizer e o dia não é marcado (a próxima conferência tenta de novo).
      if (!fala) return;
      if ((await this.emSilencio()) || (await this.emSilencioOs())) return;
      window.setTimeout(() => {
        // O dono pode ter começado algo nesse meio-tempo, bloqueado a tela, ou outra volta já ter mostrado.
        if (!this.quiet() || estaBloqueada() || lastDay() === day) return;
        if (!this.show(host, fala)) return;
        markDay(day);
      }, SHOW_DELAY_MS);
    } finally {
      this.checking = false;
    }
  }

  /** Uma checagem que achou algo enquanto o dono estava ocupado: sai na próxima volta tranquila do mesmo dia. */
  private pendente: { fala: Fala; day: string } | null = null;

  /**
   * Checagens com instrução (fala 5, L-LB3): roda no máximo uma por volta, a primeira devida. O Rust lê a
   * instrução salva pelo id, confere o teto do dia e a cota e chama o modelo; aqui só vai o retrato do dia.
   */
  async checkInstrucoes(host: FalaHost, now = new Date()) {
    // Com o Lumen pausado nada é checado nem chamado (o Rust também não chama o modelo).
    if (!LUMEN_WINDOWS || State.paused) return;
    const hoje = dayKey(now);
    const nowMs = now.getTime();
    // Uma fala achada espera a vez de sair: enquanto ela estiver pendente e válida, nenhuma checagem nova
    // gasta a cota. Se ficar velha (outro dia) ou for calada, é limpa para não bloquear checagens novas.
    if (this.pendente) {
      const { fala, day } = this.pendente;
      const caladas = State.settings.falaCaladas;
      const silenciada =
        calada(caladas, "instrucao", nowMs) ||
        (fala.instrucaoId
          ? calada(caladas, chaveCaladaInstrucao(fala.instrucaoId), nowMs)
          : false);
      if (day !== hoje || silenciada) {
        this.pendente = null;
      } else {
        if (!this.quiet() || this.checking || !IS_TAURI) return;
        let pendingCleared = false;
        this.checking = true;
        try {
          if (await this.emSilencio("instrucao")) return;
          if (await this.emSilencioOs()) return;
          const atual = this.pendente;
          if (!atual || !this.quiet()) return;
          const caladasAgora = State.settings.falaCaladas;
          const silenciadaAgora =
            calada(caladasAgora, "instrucao", nowMs) ||
            (atual.fala.instrucaoId
              ? calada(
                  caladasAgora,
                  chaveCaladaInstrucao(atual.fala.instrucaoId),
                  nowMs,
                )
              : false);
          if (atual.day !== hoje || silenciadaAgora) {
            this.pendente = null;
            pendingCleared = true;
          } else {
            this.pendente = null;
            this.show(host, atual.fala);
          }
        } finally {
          this.checking = false;
        }
        if (!pendingCleared) return;
      }
    }
    const tentativas = tentativasInstrucoes();
    const devidas = instrucoesDevidas(
      State.settings.falaInstrucoes,
      now,
      ultimasInstrucoes(),
      tentativas,
      State.settings.falaCaladas,
    );
    if (
      this.checking ||
      !IS_TAURI ||
      devidas.length === 0 ||
      calada(State.settings.falaCaladas, "instrucao", nowMs)
    )
      return;
    this.checking = true;
    try {
      if (await this.emSilencio("instrucao")) return;
      if (await this.emSilencioOs()) return;
      const devida = devidas[0];
      if (!devida) return;
      // Uma volta seguinte no mesmo minuto não repete a chamada: `checking` segura enquanto esta roda, e o
      // dia só é marcado quando o Rust diz um fim que encerra (L-MB3); falha ou ocupado tenta aos 15 e 30 min.
      let r: FalaInstrucaoResultado | null = null;
      try {
        const dia = await this.lerDia();
        const contexto = retratoDoDia({
          now,
          events: dia.events,
          tasks: dia.tasks,
          waiting: dia.waiting,
          waitingOther: dia.waitingOther,
          promises: dia.promises,
          mailCards: dia.mailCards,
          mails: dia.mails,
          notes: dia.notes,
          semLeitura: dia.semLeitura,
        });
        r = await Bridge.falaInstrucao(
          devida.id,
          contexto,
          hoje,
          agoraEmPalavras(now),
        );
      } catch {
        // Uma leitura que quebrou conta como falha: espera e tenta de novo.
      }
      const osQuietNow = await this.emSilencioOs();
      if (osQuietNow && (!r || r.fim === "silencio")) return;
      const proxima = depoisDaTentativa(r?.fim, tentativas[devida.id], now);
      guardarTentativa(devida.id, proxima);
      if (!proxima) marcarInstrucao(devida.id, hoje);
      if (r?.fim !== "avisou" || !r.texto) return;
      const fala = falaDaInstrucao(r.texto, devida.id, {
        acao: r.acao,
        actionId: r.actionId,
        decisionToken: r.decisionToken,
      });
      if (this.quiet() && !osQuietNow) this.show(host, fala);
      else this.pendente = { fala, day: hoje };
    } finally {
      this.checking = false;
    }
  }

  /**
   * Chama a síntese cruzada de briefing no Rust (`falas_briefing_sintetizar`) somente nas janelas
   * agendadas (manhã, fim do dia, semana). Em cota baixa, offline, retrato sem novidade ou erro,
   * devolve `null` sem expor falha para que a ilha use o resumo determinístico.
   */
  private async sintetizarBriefing(
    modo: BriefingModo,
    entrada: RetratoEntrada,
    now: Date,
  ): Promise<BriefingSintese | null> {
    if (!IS_TAURI || State.paused) return null;
    try {
      const contexto = retratoDoDia(entrada);
      const r = await Bridge.falaBriefing(
        modo,
        contexto,
        dayKey(now),
        agoraEmPalavras(now),
      );
      if (r?.fim !== "avisou" || !Array.isArray(r.destaques)) return null;
      const destaques = r.destaques.map((d) => d.trim()).filter(Boolean);
      if (destaques.length === 0) return null;
      const acoes: BomDiaPreparedAction[] = (r.acoes ?? [])
        .filter((a) => Boolean(a.id && a.decisionToken))
        .slice(0, MAX_BRIEFING_ACTIONS)
        .map((a) => ({
          id: a.id,
          decisionToken: a.decisionToken,
          actionLabel: a.actionLabel,
          source: "daily_briefing",
          title: a.title,
          context: a.context,
          draftPreview: a.draftPreview ?? null,
          actionKind: a.actionKind,
        }));
      return { destaques, acoes };
    } catch {
      return null;
    }
  }

  /** O que as falas leem: agenda, tarefas, quadro, promessas, e-mail, notas, memória e ações preparadas; `null` em cada fonte que não respondeu. */
  private async lerDia(now = new Date()) {
    if (!IlhaInfo.loaded) await IlhaInfo.refresh();
    const [snap, board, notesList, actionsRes] = await Promise.all([
      TasksBridge.state(),
      PainelBridge.board(),
      FlowBridge.notesList(),
      EsperandoVoceBridge.list(),
    ]);
    const cards = board.ok ? board.value : null;
    const openMailCards = cards ? mailCards(cards) : null;
    const mail = State.integrations[MAIL_ID]?.data as
      | Partial<MailCardData>
      | undefined;
    const nowMs = now.getTime();
    const preparedActions: BomDiaPreparedAction[] = actionsRes.ok
      ? actionsRes.value
          .filter(
            (item) =>
              item.source === "daily_briefing" &&
              isActionPending(item, nowMs) &&
              Boolean(item.decisionToken),
          )
          .slice(0, MAX_BRIEFING_ACTIONS)
          .map((item) => ({
            id: item.id,
            decisionToken: item.decisionToken as string,
            actionLabel: item.actionLabel,
            source: item.source,
            title: item.title,
            context: item.context,
            draftPreview: item.draftPreview,
            actionKind: item.kind,
          }))
      : [];
    const topBriefing = preparedActions[0] ?? null;
    // Conta conectada que não respondeu (L-MB4): agenda pedindo reconexão e e-mail com erro.
    const semLeitura: { nome: string; pagina: PageId }[] = [
      ...(IlhaInfo.loaded ? IlhaInfo.sources : [])
        .filter((src) => src.state === "reconnect")
        .map((src) => ({ nome: src.label, pagina: "agenda" as const })),
      ...(mail?.error
        ? [{ nome: "e-mail", pagina: "mailOverview" as const }]
        : []),
    ];
    return {
      semLeitura,
      events:
        IlhaInfo.loaded && IlhaInfo.sources.some((src) => src.state === "ok")
          ? IlhaInfo.events
          : null,
      tasks: snap ? (snap.items ?? []) : null,
      waiting: cards
        ? whatsappCards(cards).filter((c) => c.column === "precisa")
        : null,
      waitingOther: cards
        ? whatsappCards(cards).filter((c) => c.column === "esperando")
        : null,
      promises: cards
        ? cards.cards.filter(
            (c) => c.kind === "promessa" && c.column !== "feito",
          )
        : null,
      mailCards: openMailCards,
      mails: mail ? unreadMails(mail, openMailCards ?? []) : null,
      notes: notesList ? (notesList.notes ?? []) : null,
      memoriaNotas: null,
      preparedAction: topBriefing,
      preparedActions,
    };
  }

  /** Contexto do fechamento do dia: tarefas + promessas, conversas e agenda cedo de amanhã. */
  private async lerContextoFecharDia(): Promise<{
    tasks: TodoItem[];
    ctx: FecharDiaContexto;
  } | null> {
    if (!IlhaInfo.loaded) await IlhaInfo.refresh().catch(() => {});
    const [snap, board] = await Promise.all([
      TasksBridge.state(),
      PainelBridge.board(),
    ]);
    const cards = board.ok ? board.value : null;
    const hasEvents =
      IlhaInfo.loaded && IlhaInfo.sources.some((src) => src.state === "ok");
    if (!snap && !cards && !hasEvents) return null;
    return {
      tasks: snap ? (snap.items ?? []) : [],
      ctx: {
        waiting: cards
          ? whatsappCards(cards).filter((c) => c.column === "precisa")
          : null,
        waitingOther: cards
          ? whatsappCards(cards).filter((c) => c.column === "esperando")
          : null,
        promises: cards
          ? cards.cards.filter(
              (c) => c.kind === "promessa" && c.column !== "feito",
            )
          : null,
        tomorrowEvents: hasEvents ? IlhaInfo.events : null,
        showNames: State.settings.falaNomes ?? false,
      },
    };
  }

  /** Executa ou confirma a ação preparada da fala usando o token de uso único (opcionalmente por id em cartões multi-ação). */
  async confirmarAcao(
    targetActionId?: string,
  ): Promise<
    { ok: true; nextRoute: string | null } | { ok: false; error: string }
  > {
    if (this.busy) {
      return { ok: false, error: "Confirmação já em andamento." };
    }
    const fala = this.current;
    const target = targetActionId
      ? (fala?.preparedActions?.find((a) => a.id === targetActionId) ?? null)
      : (fala?.preparedActions?.[0] ?? null);
    const actionId = target?.id ?? (targetActionId ? null : fala?.actionId);
    const decisionToken =
      target?.decisionToken ?? (targetActionId ? null : fala?.decisionToken);
    if (!actionId || !decisionToken) {
      return { ok: false, error: "Nenhuma ação pronta para confirmar." };
    }
    const actionKind = target?.actionKind ?? fala?.actionKind;
    const isTaskProposal =
      actionKind === "create_task_proposal" ||
      (!target && fala?.acaoProposta?.tipo === "criar_tarefa");
    // Título e prazo não aparecem no cartão da fala: nada é gravado daqui. A rota "tasks" abre Meu dia,
    // onde fica o cartão "Esperando você" que confirma a tarefa.
    if (isTaskProposal) return { ok: true, nextRoute: "tasks" };
    this.busy = true;
    try {
      const res = await EsperandoVoceBridge.execute(actionId, decisionToken);
      if (res.ok && fala?.preparedActions && fala.preparedActions.length > 0) {
        const remaining = fala.preparedActions.filter((a) => a.id !== actionId);
        fala.preparedActions = remaining.length > 0 ? remaining : undefined;
        const nextPrimary = remaining[0];
        if (nextPrimary) {
          fala.actionId = nextPrimary.id;
          fala.decisionToken = nextPrimary.decisionToken;
          fala.confirmLabel = nextPrimary.actionLabel?.trim() || undefined;
          fala.actionKind = nextPrimary.actionKind;
        } else {
          fala.actionId = undefined;
          fala.decisionToken = undefined;
          fala.confirmLabel = undefined;
          fala.actionKind = undefined;
          fala.actions = fala.actions.filter(
            (a) => a !== "confirmarAcao" && a !== "perguntarLumen",
          );
        }
        this.version++;
      }
      return res.ok
        ? { ok: true, nextRoute: res.value.nextRoute }
        : { ok: false, error: res.error };
    } finally {
      this.busy = false;
    }
  }

  /** Dispensa uma ação preparada específica diretamente do cartão de briefing usando o token de uso único. */
  async dispensarAcao(
    actionId: string,
  ): Promise<{ ok: true } | { ok: false; error: string }> {
    if (this.busy) {
      return { ok: false, error: "Ação já em andamento." };
    }
    const fala = this.current;
    const target = fala?.preparedActions?.find((a) => a.id === actionId);
    if (!fala || !target?.decisionToken) {
      return { ok: false, error: "Nenhuma ação pronta para dispensar." };
    }
    this.busy = true;
    try {
      const res = await EsperandoVoceBridge.dismiss(
        target.id,
        target.decisionToken,
      );
      if (!res.ok) return { ok: false, error: res.error };
      const remaining = (fala.preparedActions ?? []).filter(
        (a) => a.id !== actionId,
      );
      fala.preparedActions = remaining.length > 0 ? remaining : undefined;
      const nextPrimary = remaining[0];
      if (nextPrimary) {
        fala.actionId = nextPrimary.id;
        fala.decisionToken = nextPrimary.decisionToken;
        fala.confirmLabel = nextPrimary.actionLabel?.trim() || undefined;
        fala.actionKind = nextPrimary.actionKind;
      } else {
        fala.actionId = undefined;
        fala.decisionToken = undefined;
        fala.confirmLabel = undefined;
        fala.actionKind = undefined;
        fala.actions = fala.actions.filter(
          (a) => a !== "confirmarAcao" && a !== "perguntarLumen",
        );
      }
      this.version++;
      return { ok: true };
    } finally {
      this.busy = false;
    }
  }

  /** O que "Desfazer" devolve, enquanto a fala "Até amanhã!" estiver na tela. */
  private undo: (Adiamento & { rolloverAntes?: RolloverSnapshot })[] = [];
  private busy = false;

  /** Fechar o dia (fala 3): dia útil, do horário escolhido até as 22h, só com tarefa de hoje aberta. */
  async checkFecharDia(host: FalaHost, now = new Date()) {
    const s = State.settings;
    if (
      !LUMEN_WINDOWS ||
      this.checking ||
      !IS_TAURI ||
      !(s.falaFecharDia ?? true) ||
      calada(s.falaCaladas, "fecharDia", now.getTime()) ||
      !fecharDiaDevido(now, lastDay(LAST_CLOSE_KEY), s.falaFecharDiaHora) ||
      !this.quiet()
    )
      return;
    this.checking = true;
    try {
      if (await this.emSilencio("fecharDia")) return;
      if (await this.emSilencioOs()) return;
      const contexto = await this.lerContextoFecharDia();
      if (!contexto) return;
      const day = dayKey(now);
      const sintese = await this.sintetizarBriefing(
        "evening",
        {
          now,
          events: contexto.ctx.tomorrowEvents ?? null,
          tasks: contexto.tasks,
          waiting: contexto.ctx.waiting ?? null,
          waitingOther: contexto.ctx.waitingOther ?? null,
          promises: contexto.ctx.promises ?? null,
          mails: null,
        },
        now,
      );
      // Sem nada aberto (tarefas ou compromissos extras) não há o que fechar: o dia só é marcado quando a fala aparece.
      const fala = fecharDia(contexto.tasks, now, {
        ...contexto.ctx,
        sintese,
      });
      if (!fala) return;
      if ((await this.emSilencio()) || (await this.emSilencioOs())) return;
      window.setTimeout(() => {
        if (!this.quiet() || estaBloqueada() || lastDay(LAST_CLOSE_KEY) === day)
          return;
        if (!this.show(host, fala)) return;
        markDay(day, LAST_CLOSE_KEY);
      }, SHOW_DELAY_MS);
    } finally {
      this.checking = false;
    }
  }

  /** "Adiar tudo para amanhã": cada tarefa aberta de hoje e atrasada vai para amanhã, com a mesma hora. */
  async adiarTudo(host: FalaHost, now = new Date()) {
    if (this.busy) return;
    this.busy = true;
    try {
      const snap = await TasksBridge.state();
      // Sem leitura, não dá para saber o que adiar: não mostra "0 tarefas foram para amanhã".
      if (!snap) return this.show(host, semLeituraDeTarefas());
      const plano = planoDeAdiar(snap.items ?? [], now);
      const porId = new Map((snap.items ?? []).map((t) => [t.id, t]));
      const feitos: (Adiamento & { rolloverAntes?: RolloverSnapshot })[] = [];
      for (const a of plano) {
        const orig = porId.get(a.id);
        const rolloverAntes: RolloverSnapshot = {
          original_due_date: orig?.original_due_date ?? null,
          rollover_count: orig?.rollover_count ?? 0,
          last_rollover_at: orig?.last_rollover_at ?? null,
        };
        try {
          await TasksBridge.update({
            id: a.id,
            due_date: a.depois.due_date,
            due_time: a.depois.due_time,
            clear_snooze: true,
          });
          feitos.push({ ...a, rolloverAntes });
        } catch {
          // Uma tarefa que não aceitou (apagada no meio-tempo, por exemplo) fica como estava e é contada.
        }
      }
      this.undo = feitos;
      this.show(
        host,
        adiadas(
          feitos.length,
          plano.length - feitos.length,
          recorrentesDeHoje(snap.items ?? [], now),
        ),
      );
    } finally {
      this.busy = false;
    }
  }

  /** "Desfazer": cada tarefa volta ao prazo e contador de adiamento de antes. */
  async desfazer() {
    if (this.busy) return;
    this.busy = true;
    const voltar = this.undo;
    this.undo = [];
    try {
      for (const a of voltar) {
        try {
          await TasksBridge.update({
            id: a.id,
            due_date: a.antes.due_date,
            due_time: a.antes.due_time,
            restore_rollover: a.rolloverAntes ?? null,
          });
        } catch {
          // Se uma não voltar, ela continua amanhã: nada se perde.
        }
      }
    } finally {
      this.busy = false;
    }
  }

  /** Balanço da semana: sexta no horário de fechar o dia (ou segunda de manhã se pulado), no máximo 1x por semana. */
  async checkBalancoSemanal(host: FalaHost, now = new Date()) {
    const s = State.settings;
    if (
      !LUMEN_WINDOWS ||
      this.checking ||
      !IS_TAURI ||
      calada(s.falaCaladas, "balancoSemanal", now.getTime()) ||
      !balancoSemanalDevido(
        now,
        lastDay(LAST_BALANCO_KEY),
        s.falaFecharDiaHora,
      ) ||
      !this.quiet()
    )
      return;
    const semana = semanaDoBalanco(now, s.falaFecharDiaHora);
    if (!semana) return;
    this.checking = true;
    try {
      if (await this.emSilencio("balancoSemanal")) return;
      if (await this.emSilencioOs()) return;
      if (!IlhaInfo.loaded) await IlhaInfo.refresh().catch(() => {});
      const [snap, board, weekEvents] = await Promise.all([
        TasksBridge.state(),
        PainelBridge.board(),
        IlhaInfo.pastWeekEvents(now).catch(() =>
          IlhaInfo.loaded && IlhaInfo.sources.some((src) => src.state === "ok")
            ? IlhaInfo.events
            : null,
        ),
      ]);
      if (!snap && !board.ok) return;
      const resumo = calcularBalancoSemanal({
        tasks: snap?.items ?? [],
        cards: board.ok ? board.value.cards : [],
        promises: [],
        events: weekEvents,
        now,
      });
      const sintese = resumo.hasSignals
        ? await this.sintetizarBriefing(
            "weekly",
            {
              now,
              events: weekEvents,
              tasks: snap?.items ?? null,
              waiting: board.ok
                ? whatsappCards(board.value).filter(
                    (c) => c.column === "precisa",
                  )
                : null,
              promises: null,
              mails: null,
              slippingTasks: resumo.slippingTasks,
              balancoSemanal: {
                completedCount: resumo.completedCount,
                slippingCount: resumo.slippingTasks.length,
                agingPromisesCount: resumo.agingPromises.length,
                overloadedDays: resumo.overloadedDays,
              },
            },
            now,
          )
        : null;
      const fala = falaBalancoSemanal({ ...resumo, sintese });
      if (!fala) return;
      if ((await this.emSilencio()) || (await this.emSilencioOs())) return;
      window.setTimeout(() => {
        if (
          !this.quiet() ||
          estaBloqueada() ||
          lastDay(LAST_BALANCO_KEY) === semana
        )
          return;
        if (!this.show(host, fala)) return;
        markDay(semana, LAST_BALANCO_KEY);
      }, SHOW_DELAY_MS);
    } finally {
      this.checking = false;
    }
  }

  /** A categoria está calada em `falaCaladas` ("Menos disso") neste instante? */
  estaCalada(kind: Cutucada, now = new Date()): boolean {
    return calada(State.settings.falaCaladas, kind, now.getTime());
  }

  /**
   * Uma cutucada (fala 2): distingue categoria calada (`"muted"`, que fica em silêncio total sem
   * aviso curto nem acordar a ilha) de teto diário / ilha ocupada (`"fallback"`, que degrada para o
   * aviso curto de sempre).
   */
  async cutucarResultado(
    host: FalaHost,
    fala: Fala & { kind: Cutucada },
    now = new Date(),
  ): Promise<CutucadaOutcome> {
    // As falas são do Lumen: no Coucou o aviso de sempre sai como antes.
    if (!LUMEN_WINDOWS) return "fallback";
    const s = State.settings;
    // Mute ativo sempre vence teto/ocupação: nada de aviso curto nem de acordar a ilha.
    if (calada(s.falaCaladas, fala.kind, now.getTime())) return "muted";
    // "Só avisos importantes" barra a fala: então nada conta no teto e o aviso curto de sempre sai.
    if (!popAllowed(State.quietApp, "fala")) return "fallback";
    if (await this.emSilencio(fala.kind)) return "muted";
    if (await this.emSilencioOs()) return "muted";
    const count = readCount();
    if (
      !podeCutucar(
        s.falaCutucadas ?? true,
        s.falaCaladas,
        fala.kind,
        count,
        now,
      ) ||
      !this.quiet()
    ) {
      return "fallback";
    }
    writeCount(contarCutucada(count, now));
    this.show(host, fala);
    return "shown";
  }

  /**
   * Uma cutucada (fala 2): abre a fala se as cutucadas estão ligadas, o tipo não foi calado, o teto de 3 por
   * dia não foi atingido, o dono não está ocupado e não é horário de silêncio. Devolve `false` quando não
   * abriu a fala.
   */
  async cutucar(
    host: FalaHost,
    fala: Fala & { kind: Cutucada },
    now = new Date(),
  ): Promise<boolean> {
    return (await this.cutucarResultado(host, fala, now)) === "shown";
  }

  /**
   * A cutucada de conversa (J6.1) diz quantas esperam no quadro, não só as que saíram neste ciclo.
   * Sem quadro lido, vale o que saiu no ciclo.
   */
  async cutucarConversaResultado(
    host: FalaHost,
    liberadas: number,
    now = new Date(),
  ): Promise<CutucadaOutcome> {
    if (LUMEN_WINDOWS && this.estaCalada("conversa", now)) return "muted";
    const board = await PainelBridge.board();
    const esperando = board.ok
      ? whatsappCards(board.value).filter((c) => c.column === "precisa").length
      : 0;
    return await this.cutucarResultado(
      host,
      cutucadaConversa(Math.max(esperando, liberadas)),
      now,
    );
  }

  async cutucarConversa(
    host: FalaHost,
    liberadas: number,
    now = new Date(),
  ): Promise<boolean> {
    return (
      (await this.cutucarConversaResultado(host, liberadas, now)) === "shown"
    );
  }

  /** Limpa a pendência da fala silenciável aberta (sem telemetria no backend removido). */
  registrarResultado(_outcome: "clicou" | "dispensou" | "calou") {
    if (!this.pendenteResultado) return;
    this.pendenteResultado = null;
    this.pendenteTargetHash = null;
  }

  /**
   * "Depois": guarda snooze local limitado em memória nesta sessão e persiste apenas metadados
   * opacos (`kind`, `targetHash`, `untilMs`, `day`) para reentrega após reinício.
   */
  adiarDepois(now = new Date(), durationMs = DEFAULT_SNOOZE_MS) {
    const kind = this.pendenteResultado;
    const targetHash = this.pendenteTargetHash;
    const fala = this.current;
    if (!kind) return;
    this.pendenteResultado = null;
    this.pendenteTargetHash = null;
    const bounded = clampSnoozeMs(durationMs);
    const untilMs = now.getTime() + bounded;
    const day = dayKey(new Date(untilMs));
    if (fala && isFalaSilenciavel(fala.kind)) {
      const typed = fala as Fala & { kind: FalaSilenciavel };
      const idx = this.adiadasEmMemoria.findIndex(
        (item) =>
          item.fala.kind === typed.kind && item.targetHash === targetHash,
      );
      const entry = {
        fala: typed,
        targetHash,
        untilMs,
        day,
      };
      if (idx >= 0) this.adiadasEmMemoria[idx] = entry;
      else this.adiadasEmMemoria.push(entry);
    }
    const persisted = readAdiadasPersistidas();
    const pIdx = persisted.findIndex(
      (item) => item.kind === kind && item.targetHash === targetHash,
    );
    const opaqueEntry: AdiadaPersistida = { kind, targetHash, untilMs, day };
    if (pIdx >= 0) persisted[pIdx] = opaqueEntry;
    else persisted.push(opaqueEntry);
    writeAdiadasPersistidas(persisted);
  }

  /** "Menos disso": o tipo ou a checagem da fala na tela fica calado por 7 dias (Ilha → Geral mostra e reativa). */
  menosDisso() {
    const current = this.current;
    if (!current || !isFalaSilenciavel(current.kind)) return;
    if (current.kind === "instrucao" && current.instrucaoId) {
      State.settings.falaCaladas = calar(
        State.settings.falaCaladas,
        `instrucao:${current.instrucaoId}`,
        Date.now(),
      );
      void Bridge.saveSettings(State.settings);
      this.registrarResultado("calou");
      return;
    }
    State.settings.falaCaladas = calar(
      State.settings.falaCaladas,
      current.kind,
      Date.now(),
    );
    void Bridge.saveSettings(State.settings);
    this.registrarResultado("calou");
  }

  /** Abre a vista com esta fala (também usada pela prévia). */
  show(host: FalaHost, fala: Fala): boolean {
    if (fala.kind !== "adiadas") this.undo = [];
    this.pendenteResultado = null;
    this.pendenteTargetHash = null;
    this.current = fala;
    this.version++;
    const abriu = Boolean(host.alert("fala"));
    if (abriu && isFalaSilenciavel(fala.kind)) {
      this.pendenteResultado = fala.kind;
      const targetHash =
        fala.kind === "instrucao" ? (fala.instrucaoId ?? null) : null;
      this.pendenteTargetHash = targetHash;
    }
    // Ler em voz alta (fala 4): só se a vista abriu de fato nesta chamada (o alerta pode ser barrado com a vista antiga ainda em "fala").
    if (abriu && podeFalar(State.settings.falaVoz ?? false, fala, false))
      void this.dizer(fala);
    return abriu;
  }

  /** A fala está sendo lida agora (a voz do app ainda não terminou). */
  private falando = false;

  private async dizer(fala: Fala) {
    const silencio = (await this.emSilencio()) || (await this.emSilencioOs());
    if (!podeFalar(State.settings.falaVoz ?? false, fala, silencio)) return;
    if (this.current !== fala) return;
    this.falando = true;
    try {
      await Bridge.sayFala(textoParaFalar(fala));
    } finally {
      this.falando = false;
    }
  }

  /**
   * Fechar a fala ou trocar de vista para a voz: para a leitura (`voice_stop_fala`, que não cancela a
   * ferramenta do chat). Só chama o comando quando há leitura em andamento.
   */
  pararVoz() {
    if (!this.falando) return;
    this.falando = false;
    void Bridge.pararFala();
  }

  /** Ao sair da vista "fala" (Escape, botão fechar, troca de vista ou recolhimento): para a voz e registra dispensa pendente. */
  aoSair() {
    this.pararVoz();
    this.registrarResultado("dispensou");
  }

  /** O silêncio do dono (22h às 7h por padrão, ou o que ele escolheu): sem resposta ou erro conta como silêncio. */
  private emSilencio(_kind?: FalaSilenciavel): Promise<boolean> {
    return emSilencioProativo({
      failClosedOnNull: true,
    });
  }

  /** O estado de foco do Windows (tela bloqueada, tela cheia, apresentação ou "não perturbe"). */
  private emSilencioOs(): Promise<boolean> {
    return emSilencioOs();
  }

  private quiet(): boolean {
    // "Só avisos importantes" segura a fala (ela é automática): o dia só conta quando ela aparece.
    if (!popAllowed(State.quietApp, "fala")) return false;
    return ilhaQuieta(QUIET_VIEWS);
  }
}

export const Falas = new FalasController();
registerFalaLeaveHandler(() => Falas.aoSair());
