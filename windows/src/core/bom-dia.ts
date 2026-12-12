// O bom dia na ilha (fala 1 da spec docs/superpowers/specs/2026-12-12-lumen-proativo.md). Como o resumo de
// segunda (recap/recap.ts): sai uma vez por dia, do horário escolhido até o meio-dia, no primeiro destes
// momentos: a saudação de abertura acabar ou a ilha acordar do escondido. Nada aqui roda num timer.
// O dia em que ele saiu fica no armazenamento da janela da ilha; perdê-lo só repete o bom dia uma vez.

import { Bridge, IS_TAURI, TasksBridge } from "./bridge";
import type { IslandViewName } from "./layout";
import { State } from "./state";
import { IlhaInfo } from "./ilha-info";
import { MAIL_ID, type MailCardData } from "./mail";
import { PainelBridge, mailCards, unreadMails, whatsappCards } from "./painel";
import { dayKey } from "./calendar";
import { bomDia, bomDiaDevido, calar, contarCutucada, cutucadaConversa, podeCutucar, type ContagemDoDia, type Cutucada, type Fala } from "./falas";
import { popAllowed } from "./music";
import { LUMEN_WINDOWS } from "../i18n/i18n";

export interface FalaHost {
  alert(view: IslandViewName): void;
}

const LAST_KEY = "lumen.falas.bomDia.ultimoDia";
const COUNT_KEY = "lumen.falas.cutucadas";
/** As vistas que a fala pode substituir; qualquer outra é o dono ocupado com algo. */
const QUIET_VIEWS: ReadonlySet<IslandViewName> = new Set(["overview", "empty", "settings", "greeting"]);
/** O mesmo 1,5 s do resumo de segunda: nunca cai em cima do que a acordou. */
const SHOW_DELAY_MS = 1500;

function lastDay(): string {
  try {
    return localStorage.getItem(LAST_KEY) ?? "";
  } catch {
    return "";
  }
}

function markDay(day: string) {
  try {
    localStorage.setItem(LAST_KEY, day);
  } catch {
    // Sem armazenamento: o pior caso é repetir o bom dia na próxima volta.
  }
}

function readCount(): ContagemDoDia | null {
  try {
    const raw = JSON.parse(localStorage.getItem(COUNT_KEY) ?? "null");
    return raw && typeof raw.day === "string" && typeof raw.n === "number" ? raw : null;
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

  async checkBomDia(host: FalaHost, now = new Date()) {
    const s = State.settings;
    // O relógio primeiro: no resto do dia é só isto que roda. O bom dia é do Lumen (o Coucou não tem).
    if (!LUMEN_WINDOWS || this.checking || !IS_TAURI || !(s.falaBomDia ?? true) || !bomDiaDevido(now, lastDay(), s.falaBomDiaHora) || !this.quiet()) return;
    this.checking = true;
    try {
      // O silêncio do dono (22h às 7h por padrão, ou o que ele escolheu): sem resposta conta como silêncio.
      // Quem fica de fora tenta de novo no próximo momento; o dia só é marcado quando a fala aparece.
      if ((await Bridge.proativoEmSilencio()) !== false) return;
      if (!IlhaInfo.loaded) await IlhaInfo.refresh();
      const [snap, board] = await Promise.all([TasksBridge.state(), PainelBridge.board()]);
      const cards = board.ok ? board.value : null;
      const mail = State.integrations[MAIL_ID]?.data as Partial<MailCardData> | undefined;
      const fala = bomDia({
        now,
        events: IlhaInfo.loaded && IlhaInfo.sources.some((src) => src.state === "ok") ? IlhaInfo.events : null,
        tasks: snap ? snap.items ?? [] : null,
        waiting: cards ? whatsappCards(cards).filter((c) => c.column === "precisa") : null,
        unreadMail: mail ? unreadMails(mail, mailCards(cards)).length : null,
        showNames: s.falaNomes ?? false,
      });
      // Nenhuma fonte respondeu: não há o que dizer e o dia não é marcado (a próxima conferência tenta de novo).
      if (!fala) return;
      const day = dayKey(now);
      window.setTimeout(() => {
        // O dono pode ter começado algo nesse meio-tempo, ou outra volta já ter mostrado.
        if (!this.quiet() || lastDay() === day) return;
        markDay(day);
        this.show(host, fala);
      }, SHOW_DELAY_MS);
    } finally {
      this.checking = false;
    }
  }

  /**
   * Uma cutucada (fala 2): abre a fala se as cutucadas estão ligadas, o tipo não foi calado, o teto de 3 por
   * dia não foi atingido e o dono não está ocupado. Devolve `false` para quem chamou mostrar o aviso curto
   * de sempre.
   */
  cutucar(host: FalaHost, fala: Fala & { kind: Cutucada }, now = new Date()): boolean {
    const s = State.settings;
    // "Só avisos importantes" barra a fala: então nada conta no teto e o aviso curto de sempre sai.
    if (!popAllowed(State.quietApp, "fala")) return false;
    const count = readCount();
    if (!podeCutucar(s.falaCutucadas ?? true, s.falaCaladas, fala.kind, count, now) || !this.quiet()) return false;
    writeCount(contarCutucada(count, now));
    this.show(host, fala);
    return true;
  }

  /**
   * A cutucada de conversa (J6.1) diz quantas esperam no quadro, não só as que saíram neste ciclo.
   * Sem quadro lido, vale o que saiu no ciclo.
   */
  async cutucarConversa(host: FalaHost, liberadas: number, now = new Date()): Promise<boolean> {
    const board = await PainelBridge.board();
    const esperando = board.ok ? whatsappCards(board.value).filter((c) => c.column === "precisa").length : 0;
    return this.cutucar(host, cutucadaConversa(Math.max(esperando, liberadas)), now);
  }

  /** "Menos disso": o tipo da fala na tela fica calado por 7 dias (Ilha → Geral mostra e reativa). */
  menosDisso() {
    const kind = this.current?.kind;
    if (!kind || kind === "bomDia") return;
    State.settings.falaCaladas = calar(State.settings.falaCaladas, kind, Date.now());
    void Bridge.saveSettings(State.settings);
  }

  /** Abre a vista com esta fala (também usada pela prévia). */
  show(host: FalaHost, fala: Fala) {
    this.current = fala;
    this.version++;
    host.alert("fala");
  }

  private quiet(): boolean {
    if (State.paused || State.pendingApproval) return false;
    // "Só avisos importantes" segura a fala (ela é automática): o dia só conta quando ela aparece.
    if (!popAllowed(State.quietApp, "fala")) return false;
    return State.mode !== "expanded" || QUIET_VIEWS.has(State.view);
  }
}

export const Falas = new FalasController();
