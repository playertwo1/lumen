// O resumo do dia e os vigias (J9): a parte pura. A página "Resumo e vigias" do Hub
// (hub/pages/vigia.ts) desenha o que estas funções projetam. Quem decide o que ler, quando e com que
// dose é o Rust (src-tauri/src/vigia/); aqui só se rotula e se chama o comando, sem DOM e sem timer.
// Tudo vem desligado. O nome de uma conversa só entra na tela como texto (textContent).

import { invoke } from "@tauri-apps/api/core";
import { IS_TAURI } from "./bridge";
import { t } from "../i18n/i18n";

export type VigiaKind = "message" | "mail" | "ci" | "taskToday" | "quota";
export type RunResult = "ok" | "alert" | "failed" | "skipped" | "unknown" | "sent" | "disabled";
export type CiState = "passed" | "failed" | "running" | "neutral" | "unknown";

export interface HistEntry {
  atMs: number;
  result: RunResult;
}

export interface CiInfo {
  state: CiState;
  sha: string;
  workflow: string;
}

export interface Watcher {
  id: string;
  kind: VigiaKind;
  target: string;
  intervalMin: number;
  enabled: boolean;
  offByFailures: boolean;
  failures: number;
  nextMs: number;
  ci: CiInfo | null;
  history: HistEntry[];
}

export interface ChatOption {
  chatId: string;
  name: string;
}

export interface VigiaView {
  summaryOn: boolean;
  summaryHour: number;
  summaryMin: number;
  summaryDay: string;
  beforeOn: boolean;
  ownChat: boolean;
  vigias: Watcher[];
  chats: ChatOption[];
  recent: HistEntry[];
  maxVigias: number;
  minInterval: number;
  maxInterval: number;
  defaults: Record<VigiaKind, number>;
  running: boolean;
}

export type VigiaResult<T> = { ok: true; value: T } | { ok: false; error: string };

async function ask<T>(cmd: string, args?: Record<string, unknown>): Promise<VigiaResult<T>> {
  if (!IS_TAURI) return { ok: false, error: "Disponível só no aplicativo." };
  try {
    return { ok: true, value: await invoke<T>(cmd, args) };
  } catch (err) {
    return { ok: false, error: typeof err === "string" ? err : "Falha ao falar com o aplicativo." };
  }
}

export const VigiaBridge = {
  view: () => ask<VigiaView>("vigia_view"),
  setSummary: (enabled: boolean, hour: number, minute: number) => ask<VigiaView>("vigia_set_summary", { enabled, hour, minute }),
  setBefore: (enabled: boolean) => ask<VigiaView>("vigia_set_before", { enabled }),
  add: (kind: VigiaKind, target: string, intervalMin: number) => ask<VigiaView>("vigia_add", { kind, target, intervalMin }),
  setEnabled: (id: string, enabled: boolean) => ask<VigiaView>("vigia_set_enabled", { id, enabled }),
  setInterval: (id: string, minutes: number) => ask<VigiaView>("vigia_set_interval", { id, minutes }),
  remove: (id: string) => ask<VigiaView>("vigia_remove", { id }),
  summaryNow: () => ask<VigiaView>("vigia_summary_now"),
  noteBuild: (status: number) => ask<null>("vigia_note_build", { status }),
};

export const KINDS: VigiaKind[] = ["message", "mail", "ci", "taskToday", "quota"];

export function kindLabel(kind: VigiaKind): string {
  switch (kind) {
    case "message":
      return t("A person's message");
    case "mail":
      return t("An e-mail from a sender");
    case "ci":
      return t("CI failed in a repository");
    case "taskToday":
      return t("A task is due today");
    case "quota":
      return t("Quota under 20%");
  }
}

export function kindNote(kind: VigiaKind): string {
  switch (kind) {
    case "message":
      return t("Warns when the person sends a new message. Reads the encrypted copy of the conversation.");
    case "mail":
      return t("Warns about a new unread e-mail whose address contains the text. Reads what MailCraft already read.");
    case "ci":
      return t("Warns when the latest run of the repository fails. Reads through your own gh login, with no token in Lumen. With no network the state is unknown, never passed.");
    case "taskToday":
      return t("Warns once for each task that is due today.");
    case "quota":
      return t("Warns once when the worst subscription falls under 20%.");
  }
}

/** Só o tipo que precisa de alvo (o Rust confere de novo). */
export function needsTarget(kind: VigiaKind): boolean {
  return kind === "message" || kind === "mail" || kind === "ci";
}

/** `null` quando o alvo serve; senão a frase do erro. */
export function targetError(kind: VigiaKind, value: string): string | null {
  const v = value.trim();
  switch (kind) {
    case "message":
      return v === "" ? t("Choose the conversation.") : null;
    case "mail":
      return /^[A-Za-z0-9@._+-]{3,80}$/.test(v) ? null : t("Type part of the sender's address (3 to 80 characters, no spaces).");
    case "ci":
      return /^[A-Za-z0-9_.-]{1,100}\/[A-Za-z0-9_.-]{1,100}$/.test(v) ? null : t("Use the form owner/repository.");
    default:
      return null;
  }
}

export function clampInterval(value: number, min = 1, max = 1440): number {
  if (!Number.isFinite(value)) return min;
  return Math.min(max, Math.max(min, Math.round(value)));
}

export function resultLabel(result: RunResult): string {
  switch (result) {
    case "ok":
      return t("Checked: nothing new");
    case "alert":
      return t("Warned you");
    case "failed":
      return t("Reading failed");
    case "skipped":
      return t("Window skipped");
    case "unknown":
      return t("Could not read");
    case "sent":
      return t("Delivered");
    case "disabled":
      return t("Turned off after failures");
  }
}

export function ciLabel(ci: CiInfo): string {
  switch (ci.state) {
    case "passed":
      return t("Last run passed");
    case "failed":
      return t("Last run failed");
    case "running":
      return t("Last run in progress");
    case "neutral":
      return t("Last run cancelled, skipped or none");
    case "unknown":
      return t("Last run unknown: could not read");
  }
}

/** "Commit abc1234, workflow CI", ou vazio sem commit. */
export function ciDetail(ci: CiInfo): string {
  if (!ci.sha) return "";
  return t("Commit {sha}, workflow {workflow}", { sha: ci.sha, workflow: ci.workflow || "—" });
}

const two = (n: number) => String(n).padStart(2, "0");

/** "7" e "5" -> "07:05". */
export function timeLabel(hour: number, minute: number): string {
  return `${two(hour)}:${two(minute)}`;
}

/** "05/12 14:30", na hora local do computador. */
export function clock(ms: number): string {
  const d = new Date(ms);
  return `${two(d.getDate())}/${two(d.getMonth() + 1)} ${two(d.getHours())}:${two(d.getMinutes())}`;
}

/** Quando o vigia confere de novo, ou vazio se está desligado ou ainda não rodou. */
export function nextLabel(w: Watcher): string {
  if (!w.enabled || w.nextMs <= 0) return "";
  return t("Next check: {time}", { time: clock(w.nextMs) });
}

/** A frase de falhas: vazia sem falha. */
export function failureNote(w: Watcher): string {
  if (w.offByFailures) return t("Turned off after 10 failures in a row. Turn it on to try again.");
  return w.failures > 0 ? t("{count} failures in a row", { count: String(w.failures) }) : "";
}
