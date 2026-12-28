// O WhatsApp pessoal (J1) nos Ajustes: o que src-tauri/src/whatsapp/pessoal.rs informa e as frases
// que a tela escolhe a partir dos códigos. O Rust só manda códigos; nenhum texto de mensagem passa
// por aqui, só o nome da conversa que a ponte lista, para a tela mostrar.

import { t } from "../i18n/runtime";

export type PessoalLink =
  | {
      state:
        | "off"
        | "connecting"
        | "noDevice"
        | "connected"
        | "down"
        | "badUrl";
    }
  | { state: "failed"; detail: string };

export type PessoalReason =
  | "individual"
  | "groupOn"
  | "groupOff"
  | "noRead"
  | "notAChat";

export interface PessoalChat {
  id: string;
  name: string;
  group: boolean;
  reason: PessoalReason;
  /** Quantas mensagens a cópia cifrada tem dessa conversa. */
  copied: number;
  /** O que a janela de 48 h / 50 mensagens deixou de fora: `unknown` quando a ponte não deixou contar. */
  more: PessoalMore;
}

export interface PessoalMore {
  count: number;
  unknown: boolean;
}

export interface PessoalPrefs {
  enabled: boolean;
  port: number;
  approvalPort: number;
  autoStart: boolean;
  bridgePath: string;
  groupsOn: string[];
  noRead: string[];
}

/** PessoalView em src-tauri/src/whatsapp/pessoal.rs. */
export interface PessoalView {
  prefs: PessoalPrefs;
  link: PessoalLink;
  me: string | null;
  chats: PessoalChat[];
  storedMessages: number;
  storedChats: number;
  store: "ok" | "noKey" | "reset";
  lastSyncMs: number;
  /** Áudios esperando a transcrição (só a contagem). */
  audioQueued: number;
  bridgeRunning: boolean;
  defaultPort: number;
  defaultApprovalPort: number;
  bridgeDir: string;
}

/** O QR de pareamento que o Rust já desenhou (pessoal_qr): só o SVG e quando expira (epoch ms). */
export interface PessoalQr {
  svg: string;
  expiresAt: number | null;
}

/** Quanto o QR vale a pena sendo pedido: a ponte do Lumen no ar, ligada e sem aparelho vinculado. */
export function pessoalQrWanted(
  view: Pick<PessoalView, "link" | "bridgeRunning" | "prefs"> | null,
): boolean {
  return (
    !!view &&
    view.prefs.enabled &&
    view.bridgeRunning &&
    view.link.state === "noDevice"
  );
}

const QR_MIN_MS = 5_000;
const QR_MAX_MS = 60_000;
const QR_UNKNOWN_MS = 20_000;

/** Daqui a quanto pedir o QR de novo: um pouco antes de expirar, nunca mais rápido que 5 s nem mais lento que 60 s. */
export function pessoalQrDelay(
  expiresAt: number | null | undefined,
  now: number,
): number {
  if (expiresAt == null || !Number.isFinite(expiresAt)) return QR_UNKNOWN_MS;
  return Math.max(QR_MIN_MS, Math.min(QR_MAX_MS, expiresAt - now - 2_000));
}

/** O SVG como endereço de imagem: vai num <img>, nunca como HTML. */
export function pessoalQrSrc(svg: string): string {
  return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
}

/** O estado real da ponte, em palavras. */
export function pessoalLinkLabel(
  link: PessoalLink,
  me: string | null = null,
): string {
  switch (link.state) {
    case "off":
      return t("Turned off in Settings");
    case "badUrl":
      return t("The bridge address isn’t valid");
    case "connecting":
      return t("The bridge is up and connecting to WhatsApp…");
    case "noDevice":
      return t("The bridge is up, but no phone is linked to this number yet");
    case "connected":
      return me ? t("Connected as {number}", { number: me }) : t("Connected");
    case "down":
      return t("The bridge is down: nothing answers on its port");
    case "failed":
      return t("The bridge answered with an error: {detail}", {
        detail: link.detail,
      });
  }
}

export function pessoalLinkColor(link: PessoalLink): string {
  switch (link.state) {
    case "connected":
      return "#22C55E";
    case "connecting":
    case "noDevice":
      return "#F5B83D";
    case "off":
      return "#6B7079";
    default:
      return "#F4505E";
  }
}

/** Por que uma conversa é (ou não) lida. */
export function pessoalReasonLabel(reason: PessoalReason): string {
  switch (reason) {
    case "individual":
      return t("Individual chat: read");
    case "groupOn":
      return t("Group you turned on: read");
    case "groupOff":
      return t("Group not turned on: not read");
    case "noRead":
      return t("Marked not to read");
    case "notAChat":
      return t("Not a conversation");
  }
}

/** O marcador do que ficou fora da janela de leitura ("e mais N mensagens"); vazio quando nada ficou. */
export function pessoalMoreLabel(more: PessoalMore | undefined): string {
  if (!more || (more.count === 0 && !more.unknown)) return "";
  if (more.unknown) return t("and more messages");
  return more.count === 1
    ? t("and 1 more message")
    : t("and {count} more messages", { count: more.count });
}

/** Quantos áudios esperam a transcrição; vazio quando nenhum. */
export function pessoalAudioLine(queued: number): string {
  return queued > 0
    ? t("Voice notes waiting to be transcribed: {count}", { count: queued })
    : "";
}

/** A linha da cópia cifrada, sem texto nenhum. */
export function pessoalStoreLine(
  view: Pick<PessoalView, "store" | "storedMessages" | "storedChats">,
): string {
  if (view.store === "noKey")
    return t(
      "No encrypted copy: the Windows credential store gave no key, so nothing is read or saved.",
    );
  const line = t(
    "Encrypted copy on this computer: {messages} messages in {chats} chats. The key is in the Windows Credential Manager.",
    {
      messages: view.storedMessages,
      chats: view.storedChats,
    },
  );
  return view.store === "reset"
    ? `${line} ${t("The earlier copy would not open with this key; it was set aside and a new one started.")}`
    : line;
}

/** Conversas na ordem da tela: individuais lidas, grupos ligados, grupos não ligados, "não ler". */
export function sortChats(chats: PessoalChat[]): PessoalChat[] {
  const rank = (c: PessoalChat) =>
    c.reason === "individual"
      ? 0
      : c.reason === "groupOn"
        ? 1
        : c.reason === "groupOff"
          ? 2
          : 3;
  return chats
    .filter((c) => c.reason !== "notAChat")
    .sort((a, b) => rank(a) - rank(b) || a.name.localeCompare(b.name, "pt-BR"));
}
