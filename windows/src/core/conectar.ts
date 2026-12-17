// Conectar o Orbit e o Google Agenda só com cliques (a parte pura e as pontes). As telas
// (hub/conectar.ts) desenham o que estas funções projetam. Nenhum caminho, JSON ou token é digitado:
// a pasta vem da detecção ou do seletor do sistema, e o arquivo do Google é lido pelo Rust, que o
// guarda no cofre do sistema. O conteúdo do arquivo nunca passa por aqui.
// Frases em português puro, escritas direto (sem passar por `t`).

import { ask, type AskResult } from "./ask";
import { Bridge, GoogleBridge, type GoogleStatus, IS_TAURI } from "./bridge";
import { formatUserError } from "./user-error";

/** Os passos de "Criar o acesso no Google (uma vez só)". */
export interface GoogleStep {
  id: string;
  title: string;
  text: string;
  /** O texto do botão que abre o link no navegador. */
  button: string;
  url: string;
}

export const GOOGLE_STEPS: GoogleStep[] = [
  {
    id: "projeto",
    title: "Criar um projeto",
    text: "Dê qualquer nome, por exemplo Lumen. É só um espaço seu no Google.",
    button: "Abrir criar projeto",
    url: "https://console.cloud.google.com/projectcreate",
  },
  {
    id: "api",
    title: "Ativar a Google Calendar API",
    text: "Na página que abrir, clique em Ativar.",
    button: "Abrir Google Calendar API",
    url: "https://console.cloud.google.com/apis/library/calendar-json.googleapis.com",
  },
  {
    id: "consentimento",
    title: "Tela de consentimento",
    text: "Escolha Externo e preencha só o nome e o seu e-mail. Em Usuários de teste, adicione o seu próprio e-mail do Google.",
    button: "Abrir tela de consentimento",
    url: "https://console.cloud.google.com/apis/credentials/consent",
  },
  {
    id: "credencial",
    title: "Criar o ID do cliente",
    text: "Em Tipo de aplicativo, escolha App para computador, crie e clique em Fazer download do JSON.",
    button: "Abrir criar ID do cliente",
    url: "https://console.cloud.google.com/apis/credentials/oauthclient",
  },
];

/** Por que o Google vai avisar "app não verificado". */
export const UNVERIFIED_NOTE =
  "Na hora de entrar, o Google vai avisar que o app não foi verificado. É normal: o app é o seu, criado por você. Clique em Avançado e depois em Acessar.";

/** Em que ponto do assistente o dono está. */
export type WizardPhase = "criar" | "entrar" | "pronto";

export function wizardPhase(status: GoogleStatus | null): WizardPhase {
  if (status?.connected) return "pronto";
  if (status?.configured) return "entrar";
  return "criar";
}

/** "Conectado como <e-mail>" ou "Não conectado". */
export function googleStateLabel(status: GoogleStatus | null): string {
  if (!status?.connected) return "Não conectado";
  return status.email ? `Conectado como ${status.email}` : "Conectado";
}

/** O nome do arquivo de um caminho do Windows ou do Linux. */
export function fileName(path: string): string {
  return path.split(/[\\/]/).filter(Boolean).pop() ?? path;
}

/** A mensagem de erro em português simples, com o que fazer. */
export function friendlyError(err: unknown): string {
  const formatted = formatUserError(
    err,
    "Algo deu errado ao conectar com o Google. Tente de novo.",
    { context: "conectar.google" },
  );
  const raw = formatted.detail;
  if (!raw) return "Algo deu errado. Tente de novo.";
  if (/access_denied|recusado/i.test(raw)) {
    return "O Google não deixou entrar. Confira se o seu e-mail está em Usuários de teste (passo 3) e tente de novo.";
  }
  if (/state/i.test(raw)) {
    return "A resposta do Google não bateu. Feche a aba do navegador e clique em Entrar com Google de novo.";
  }
  if (/troca de código|invalid_client|invalid_grant/i.test(raw)) {
    return "O Google recusou o acesso. Baixe o JSON de novo (passo 4), escolha o arquivo e tente entrar outra vez.";
  }
  if (/tempo|timeout|timed out|expirou/i.test(raw)) {
    return "Demorou demais. Clique em Entrar com Google e conclua no navegador.";
  }
  return formatted.text;
}

// ── Orbit ─────────────────────────────────────────────────────────────────────

/** O que a área do Orbit mostra: conectado, achei uma pasta, ou nada achado. */
export type OrbitConnectView =
  | { kind: "connected"; root: string }
  | { kind: "found"; root: string }
  | { kind: "missing" };

export function orbitConnectView(
  connected: boolean,
  configuredRoot: string,
  detected: string | null,
): OrbitConnectView {
  if (connected) return { kind: "connected", root: configuredRoot };
  if (detected) return { kind: "found", root: detected };
  return { kind: "missing" };
}

/** O erro do Orbit em português simples (o Rust já escreve assim; aqui só o que sobra). */
export function orbitError(error: string): string {
  return (
    error.trim() || "Não consegui conectar o Orbit. Escolha a pasta de novo."
  );
}

export const ConectarBridge = {
  /** Procura a pasta do Orbit; `null` quando não achou. Não grava nada. */
  detectOrbit: () => ask<string | null>("orbit_detect"),
  /** O seletor de pasta do sistema; `null` quando o dono cancela. */
  pickFolder: async (): Promise<AskResult<string | null>> =>
    ask<string | null>("pick_folder", { start: null }),
  /** O `client_secret_*.json` mais recente em Downloads (só o caminho). */
  findDownload: () => ask<string | null>("google_find_client_download"),
  /** O seletor de arquivo: o Rust lê, valida e guarda. `null` quando o dono cancela. */
  pickClientFile: () => ask<GoogleStatus | null>("google_pick_client_file"),
  /** Importa o arquivo que o dono confirmou. */
  importClientFile: (path: string) =>
    ask<GoogleStatus>("google_import_client_file", { path }),
  /** Abre um link no navegador. */
  openUrl: async (url: string): Promise<void> => {
    if (IS_TAURI) await Bridge.openUrl(url);
  },
  status: async (): Promise<AskResult<GoogleStatus>> => {
    try {
      return { ok: true, value: await GoogleBridge.status() };
    } catch (err) {
      return { ok: false, error: friendlyError(err) };
    }
  },
  signIn: async (): Promise<AskResult<GoogleStatus>> => {
    try {
      return { ok: true, value: await GoogleBridge.signIn() };
    } catch (err) {
      return { ok: false, error: friendlyError(err) };
    }
  },
};
