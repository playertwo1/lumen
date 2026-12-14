// O bom dia na ilha (fala 1 da spec docs/superpowers/specs/2026-12-12-lumen-proativo.md). Como o resumo de
// segunda (recap/recap.ts): sai uma vez por dia, do horário escolhido até o meio-dia, na abertura, ao
// acordar a ilha ou pelo agendador próprio de 1 minuto (para disparar no horário configurado mesmo sem o
// usuário encostar na ilha). O dia em que ele saiu fica no armazenamento da janela da ilha.

import { Bridge, IS_TAURI, TasksBridge } from "./bridge";
import { islandText, type IslandNotice } from "./avisos";
import type { CompactNoticePriority } from "./compact-queue";
import type { IslandViewName } from "./layout";
import { State, type Settings } from "./state";
import { IlhaInfo } from "./ilha-info";
import { MAIL_ID, type MailCardData } from "./mail";
import { PainelBridge, mailCards, unreadMails, whatsappCards } from "./painel";
import { dayKey } from "./calendar";
import {
  adiadas,
  agoraEmPalavras,
  bomDia,
  bomDiaDevido,
  calada,
  calar,
  chaveCaladaInstrucao,
  contarCutucada,
  cutucadaConversa,
  falaAutoPausa,
  falaDaInstrucao,
  fecharDia,
  fecharDiaDevido,
  instrucoesDevidas,
  isFalaSilenciavel,
  planoDeAdiar,
  podeCutucar,
  podeFalar,
  retratoDoDia,
  textoParaFalar,
  recorrentesDeHoje,
  semLeituraDeTarefas,
  depoisDaTentativa,
  type Adiamento,
  type ContagemDoDia,
  type Cutucada,
  type Fala,
  type FalaSilenciavel,
  type TentativaInstrucao,
} from "./falas";
import { popAllowed } from "./music";
import { NOMES_FONTE } from "./atencao";
import { estaBloqueada, portao, silencioAgora } from "../island/atencao";
import { LUMEN_WINDOWS } from "../i18n/i18n";
import { registerFalaLeaveHandler } from "./bom-dia-slot";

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

export interface ProativoAvisoHost extends FalaHost {
  revealSilently?(): boolean | undefined;
  pushCompactNotice(
    text: string,
    color: string,
    action?: unknown,
    ttlMs?: number,
    urgent?: boolean,
    priority?: CompactNoticePriority,
  ): boolean | undefined;
}

const LAST_KEY = "lumen.falas.bomDia.ultimoDia";
const LAST_CLOSE_KEY = "lumen.falas.fecharDia.ultimoDia";
const COUNT_KEY = "lumen.falas.cutucadas";
const INSTRUCOES_KEY = "lumen.falas.instrucoes.ultimas";
const TENTATIVAS_KEY = "lumen.falas.instrucoes.tentativas";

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
  "settings",
  "greeting",
]);
/** O mesmo 1,5 s do resumo de segunda: nunca cai em cima do que a acordou. */
const SHOW_DELAY_MS = 1500;
/** Intervalo do agendador próprio das falas (1 min): dispara no horário mesmo sem tocar na ilha. */
export const FALAS_SCHEDULER_INTERVAL_MS = 60_000;

/** Verdadeiro quando ao menos uma fala agendada (bom-dia, fechar-dia ou instrução ativa) está ligada. */
export function hasScheduledFalas(
  settings: Pick<Settings, "falaBomDia" | "falaFecharDia" | "falaInstrucoes">,
): boolean {
  if (settings.falaBomDia ?? true) return true;
  if (settings.falaFecharDia ?? true) return true;
  return (settings.falaInstrucoes ?? []).some((i) => i.ligada);
}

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
  private schedulerTimer: number | null = null;
  private schedulerHost: FalaHost | null = null;
  /** Fala silenciável aberta aguardando resultado único (evita duplicidade ao sair). */
  private pendenteResultado: FalaSilenciavel | null = null;

  /**
   * Executa bom-dia, fechar-dia e checagens com IA em série (sem disputarem a trava `checking`),
   * coalescendo disparos sobrepostos em uma única passada seguinte.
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
          await this.checkBomDia(current.host, ts);
          await this.checkFecharDia(current.host, ts);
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

  /** Confere bom-dia, fechar-dia e checagens agendadas com IA em série. */
  checkAgendadas(host: FalaHost, now?: Date) {
    void this.runChecks(host, now);
  }

  /**
   * Inicia o agendador próprio para que bom-dia, fechar-dia e checagens com IA disparem no horário
   * configurado mesmo quando o usuário não encostou na ilha. Só mantém timer ativo se houver alguma
   * fala agendada ligada.
   */
  startScheduler(host: FalaHost, intervalMs = FALAS_SCHEDULER_INTERVAL_MS) {
    this.schedulerHost = host;
    this.stopScheduler();
    if (
      !LUMEN_WINDOWS ||
      !IS_TAURI ||
      typeof window === "undefined" ||
      !hasScheduledFalas(State.settings)
    ) {
      return;
    }
    this.schedulerTimer = window.setInterval(() => {
      this.checkAgendadas(host);
    }, intervalMs);
  }

  /** Para o agendador próprio (0 % de CPU quando tudo está desligado ou em testes). */
  stopScheduler() {
    if (this.schedulerTimer != null && typeof window !== "undefined") {
      window.clearInterval(this.schedulerTimer);
    }
    this.schedulerTimer = null;
  }

  /** Sincroniza o agendador após alteração de preferências (`settings-changed`). */
  syncScheduler(host?: FalaHost, intervalMs = FALAS_SCHEDULER_INTERVAL_MS) {
    const target = host ?? this.schedulerHost;
    if (!target) return;
    this.schedulerHost = target;
    if (
      LUMEN_WINDOWS &&
      IS_TAURI &&
      typeof window !== "undefined" &&
      hasScheduledFalas(State.settings)
    ) {
      if (this.schedulerTimer == null) {
        this.schedulerTimer = window.setInterval(() => {
          this.checkAgendadas(target);
        }, intervalMs);
      }
    } else {
      this.stopScheduler();
    }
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
      if (!(await this.permitidoPelaPolitica(host, "bomDia"))) return;
      const day = dayKey(now);
      // Se o resumo do dia já saiu pelo broker Rust (ex.: vigia), não repete o bom dia na ilha.
      if ((await Bridge.proativoBriefingEntregue(day)) === true) {
        markDay(day);
        return;
      }
      const dia = await this.lerDia();
      const fala = bomDia({
        now,
        events: dia.events,
        tasks: dia.tasks,
        waiting: dia.waiting,
        unreadMail: dia.mails ? dia.mails.length : null,
        showNames: s.falaNomes ?? false,
        semLeitura: dia.semLeitura,
      });
      // Nenhuma fonte respondeu: não há o que dizer e o dia não é marcado (a próxima conferência tenta de novo).
      if (!fala) return;
      if ((await this.emSilencio()) || (await this.emSilencioOs())) return;
      window.setTimeout(() => {
        // O dono pode ter começado algo nesse meio-tempo, bloqueado a tela, ou outra volta já ter mostrado.
        if (!this.quiet() || estaBloqueada() || lastDay() === day) return;
        if (!this.show(host, fala)) return;
        markDay(day);
        void Bridge.proativoMarcarBriefing(day);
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
        (fala.instrucaoId != null &&
          calada(caladas, chaveCaladaInstrucao(fala.instrucaoId), nowMs));
      if (day !== hoje || silenciada) {
        this.pendente = null;
      } else {
        if (!this.quiet() || this.checking || !IS_TAURI) return;
        this.checking = true;
        try {
          if (await this.emSilencio("instrucao")) return;
          if (await this.emSilencioOs()) return;
          if (!(await this.permitidoPelaPolitica(host, "instrucao"))) return;
          const atual = this.pendente;
          if (!atual || !this.quiet()) return;
          const caladasAgora = State.settings.falaCaladas;
          const silenciadaAgora =
            calada(caladasAgora, "instrucao", nowMs) ||
            (atual.fala.instrucaoId != null &&
              calada(
                caladasAgora,
                chaveCaladaInstrucao(atual.fala.instrucaoId),
                nowMs,
              ));
          if (atual.day !== hoje || silenciadaAgora) {
            this.pendente = null;
            return;
          }
          this.pendente = null;
          this.show(host, atual.fala);
        } finally {
          this.checking = false;
        }
        return;
      }
    }
    const tentativas = tentativasInstrucoes();
    const devida = instrucoesDevidas(
      State.settings.falaInstrucoes,
      now,
      ultimasInstrucoes(),
      tentativas,
      State.settings.falaCaladas,
    )[0];
    if (
      this.checking ||
      !IS_TAURI ||
      !devida ||
      calada(State.settings.falaCaladas, "instrucao", nowMs)
    )
      return;
    this.checking = true;
    try {
      if (await this.emSilencio("instrucao")) return;
      if (await this.emSilencioOs()) return;
      if (!(await this.permitidoPelaPolitica(host, "instrucao"))) return;
      // Uma volta seguinte no mesmo minuto não repete a chamada: `checking` segura enquanto esta roda, e o
      // dia só é marcado quando o Rust diz um fim que encerra (L-MB3); falha ou ocupado tenta aos 15 e 30 min.
      let r: { fim: string; texto: string | null } | null = null;
      try {
        const dia = await this.lerDia();
        const contexto = retratoDoDia({
          now,
          events: dia.events,
          tasks: dia.tasks,
          waiting: dia.waiting,
          mails: dia.mails,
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
      const fala = falaDaInstrucao(r.texto, devida.id);
      if (this.quiet() && !osQuietNow) this.show(host, fala);
      else this.pendente = { fala, day: hoje };
    } finally {
      this.checking = false;
    }
  }

  /** O que as falas leem: agenda, tarefas, quadro e e-mail; `null` em cada fonte que não respondeu. */
  private async lerDia() {
    if (!IlhaInfo.loaded) await IlhaInfo.refresh();
    const [snap, board] = await Promise.all([
      TasksBridge.state(),
      PainelBridge.board(),
    ]);
    const cards = board.ok ? board.value : null;
    const mail = State.integrations[MAIL_ID]?.data as
      | Partial<MailCardData>
      | undefined;
    // Conta conectada que não respondeu (L-MB4): agenda pedindo reconexão e e-mail com erro.
    const semLeitura = [
      ...(IlhaInfo.loaded ? IlhaInfo.sources : [])
        .filter((src) => src.state === "reconnect")
        .map((src) => ({ nome: src.label, pagina: "agenda" })),
      ...(mail?.error ? [{ nome: "e-mail", pagina: "mailOverview" }] : []),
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
      mails: mail ? unreadMails(mail, mailCards(cards)) : null,
    };
  }

  /** O que "Desfazer" devolve, enquanto a fala "Até amanhã!" estiver na tela. */
  private undo: Adiamento[] = [];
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
      if (!(await this.permitidoPelaPolitica(host, "fecharDia"))) return;
      const snap = await TasksBridge.state();
      if (!snap) return;
      const day = dayKey(now);
      // Sem nada de hoje aberto não há o que fechar: nada aparece e o dia não é marcado, então uma tarefa
      // criada depois ainda pode fechar o dia. O dia só é marcado quando a fala aparece.
      const fala = fecharDia(snap.items ?? [], now);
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
      const feitos: Adiamento[] = [];
      for (const a of plano) {
        try {
          await TasksBridge.update({
            id: a.id,
            due_date: a.depois.due_date,
            due_time: a.depois.due_time,
            clear_snooze: true,
          });
          feitos.push(a);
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

  /** "Desfazer": cada tarefa volta ao prazo de antes. */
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
          });
        } catch {
          // Se uma não voltar, ela continua amanhã: nada se perde.
        }
      }
    } finally {
      this.busy = false;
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
    if (!(await this.permitidoPelaPolitica(host, fala.kind))) return "fallback";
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
      if (
        (s.falaCutucadas ?? true) &&
        !calada(s.falaCaladas, fala.kind, now.getTime()) &&
        this.quiet()
      ) {
        void Bridge.proativoRegistrar(fala.kind, "pulou");
      }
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
    if (!(await this.permitidoPelaPolitica(host, "conversa"))) return false;
    return (
      (await this.cutucarConversaResultado(host, liberadas, now)) === "shown"
    );
  }

  /** Confere a política adaptativa do Rust. Se a pausa automática disparar, mostra o aviso único de "Religar". */
  private async permitidoPelaPolitica(
    host: FalaHost,
    kind: string,
  ): Promise<boolean> {
    const decision = await Bridge.proativoPodeAvisar(kind);
    if (!decision) return true;
    if (decision.resumeNotice) {
      this.show(host, falaAutoPausa());
      return false;
    }
    return decision.allowed;
  }

  /** Registra uma única vez o resultado da fala silenciável aberta e limpa a pendência. */
  registrarResultado(outcome: "clicou" | "dispensou" | "calou") {
    const kind = this.pendenteResultado;
    if (!kind) return;
    this.pendenteResultado = null;
    void Bridge.proativoRegistrar(kind, outcome);
  }

  /** "Menos disso": o tipo ou a checagem da fala na tela fica calado por 7 dias (Ilha → Geral mostra e reativa). */
  menosDisso() {
    const current = this.current;
    if (!current || !isFalaSilenciavel(current.kind)) return;
    const key =
      current.kind === "instrucao" && current.instrucaoId
        ? chaveCaladaInstrucao(current.instrucaoId)
        : current.kind;
    State.settings.falaCaladas = calar(
      State.settings.falaCaladas,
      key,
      Date.now(),
    );
    void Bridge.saveSettings(State.settings);
    this.registrarResultado("calou");
  }

  /** "Religar": encerra a pausa automática global e restaura os avisos. */
  religar() {
    void Bridge.proativoReligar();
  }

  /** Abre a vista com esta fala (também usada pela prévia). */
  show(host: FalaHost, fala: Fala): boolean {
    if (fala.kind !== "adiadas") this.undo = [];
    this.pendenteResultado = null;
    this.current = fala;
    this.version++;
    const abriu = Boolean(host.alert("fala"));
    if (abriu && isFalaSilenciavel(fala.kind)) {
      this.pendenteResultado = fala.kind;
      const targetHash =
        fala.kind === "instrucao" ? (fala.instrucaoId ?? null) : null;
      void Bridge.proativoRegistrar(fala.kind, "mostrou", targetHash);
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
  private async emSilencio(kind?: FalaSilenciavel): Promise<boolean> {
    try {
      const emSilencio = await Bridge.proativoEmSilencio();
      if (emSilencio === true && kind) {
        void Bridge.proativoRegistrar(kind, "pulou");
      }
      return emSilencio !== false;
    } catch {
      return true;
    }
  }

  /** O estado de foco do Windows (tela bloqueada, tela cheia, apresentação ou "não perturbe"). */
  private async emSilencioOs(): Promise<boolean> {
    try {
      return (await silencioAgora()) !== null;
    } catch {
      return false;
    }
  }

  private quiet(): boolean {
    if (State.paused || State.pendingApproval) return false;
    // "Só avisos importantes" segura a fala (ela é automática): o dia só conta quando ela aparece.
    if (!popAllowed(State.quietApp, "fala")) return false;
    return State.mode !== "expanded" || QUIET_VIEWS.has(State.view);
  }
}

export const Falas = new FalasController();
registerFalaLeaveHandler(() => Falas.aoSair());

export type ProativoAvisoDeliveryStatus = "displayed" | "suppressed" | "muted";

function ackProativoEntrega(
  deliveryId: string | undefined,
  status: ProativoAvisoDeliveryStatus,
): void {
  if (!deliveryId) return;
  void Bridge.proativoConfirmarEntrega(deliveryId, status);
}

/**
 * Trata o evento `proativo-aviso` vindo do broker Rust:
 * - se `"conversa"` está calada em `falaCaladas`, suprime `waiting` completamente (sem fallback curto);
 * - se teto diário ou ilha ocupada impedem a fala, permite o aviso curto de fallback;
 * - quando a ilha está escondida, tenta revelar silenciosamente (sem roubar foco e respeitando `quietApp`);
 * - confirma ao broker Rust (`proativo_confirmar_entrega`) se o aviso foi exibido, silenciado ou suprimido.
 */
export async function handleProativoAviso(
  island: ProativoAvisoHost,
  notice: IslandNotice,
  now = new Date(),
): Promise<ProativoAvisoDeliveryStatus> {
  if (State.paused) {
    ackProativoEntrega(notice.deliveryId, "suppressed");
    return "suppressed";
  }
  try {
    if ((await Bridge.proativoEmSilencio()) !== false) {
      ackProativoEntrega(notice.deliveryId, "muted");
      return "muted";
    }
  } catch {
    ackProativoEntrega(notice.deliveryId, "muted");
    return "muted";
  }
  const waiting =
    notice.waiting > 0 && Falas.estaCalada("conversa", now)
      ? 0
      : notice.waiting;
  if (waiting === 0 && notice.others === 0) {
    ackProativoEntrega(notice.deliveryId, "muted");
    return "muted";
  }
  const effective: IslandNotice = {
    waiting,
    others: notice.others,
    source: notice.source,
    deliveryId: notice.deliveryId,
  };
  const entregar = async (): Promise<ProativoAvisoDeliveryStatus> => {
    if (State.paused) {
      ackProativoEntrega(notice.deliveryId, "suppressed");
      return "suppressed";
    }
    // Só conversa esperando vira cutucada (abre a fala); um grupo de avisos continua o aviso curto.
    if (effective.waiting > 0 && effective.others === 0) {
      const outcome = await Falas.cutucarConversaResultado(
        island,
        effective.waiting,
        now,
      );
      if (outcome === "shown") {
        ackProativoEntrega(notice.deliveryId, "displayed");
        return "displayed";
      }
      if (outcome === "muted") {
        ackProativoEntrega(notice.deliveryId, "muted");
        return "muted";
      }
    }
    if (State.mode === "expanded") {
      ackProativoEntrega(notice.deliveryId, "suppressed");
      return "suppressed";
    }
    if (State.mode === "hidden") {
      if (typeof island.revealSilently === "function") {
        const revealed = island.revealSilently();
        const modeAfter: string = State.mode;
        if (revealed === false || modeAfter !== "compact") {
          ackProativoEntrega(notice.deliveryId, "suppressed");
          return "suppressed";
        }
      } else if (!popAllowed(State.quietApp, null)) {
        ackProativoEntrega(notice.deliveryId, "suppressed");
        return "suppressed";
      }
    }
    const shown = island.pushCompactNotice(
      islandText(effective),
      "#38BDF8",
      effective.source === "vigia"
        ? { kind: "hubPage", page: "vigia" }
        : { kind: "hubPage", page: "avisos" },
      9000,
      effective.waiting > 0,
      "alert",
    );
    if (shown === false) {
      ackProativoEntrega(notice.deliveryId, "suppressed");
      return "suppressed";
    }
    ackProativoEntrega(notice.deliveryId, "displayed");
    return "displayed";
  };
  const decisao = await portao(
    {
      fonte: "proativo",
      app: NOMES_FONTE.proativo,
      conversa: effective.source === "vigia" ? "Vigias" : "Avisos",
    },
    () => {
      void entregar();
    },
    false,
  );
  // Na fila do silêncio do Windows o aviso ainda não foi entregue: a confirmação ao broker sai quando ele aparecer.
  if (decisao === "fila") return "suppressed";
  return entregar();
}
