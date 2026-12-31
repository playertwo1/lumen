// Login ChatGPT nas configurações do Chat: permite usar a assinatura do plano
// pelo navegador, alternar entre contas salvas no cofre do sistema e encerrar sessão.

import { Bridge, type ChatGptAccountStatus } from "../core/bridge";
import { alertBanner, statusBanner } from "../core/live-region";
import { userErrorText } from "../core/user-error";
import type { Settings } from "../core/state";
import { createInlineConfirmScope } from "../hub/ui";
import { clear, h } from "../views/dom";
import { wireDestructiveAction } from "./parts";

export type ChatGptSectionDeps = (
  | { getSettings: () => Settings; settings?: undefined }
  | { settings: Settings; getSettings?: undefined }
) & {
  save: () => Promise<void>;
  onUpdated?: () => void;
  registerView?: (draw: () => void) => void;
};

export function chatGptAccountSection(
  initial: ChatGptAccountStatus | null,
  initialError: string | null,
  deps: ChatGptSectionDeps,
): HTMLElement {
  const { save, onUpdated, registerView } = deps;
  const currentSettings = (): Settings =>
    deps.getSettings ? deps.getSettings() : deps.settings;
  const add = h("button", {
    class: "primary chatgpt-signin-btn",
    text: "Continuar com ChatGPT",
  }) as HTMLButtonElement;
  const body = h("div", { class: "chatgpt-body" });
  const section = h(
    "section",
    { class: "chatgpt-section" },
    h(
      "div",
      { class: "chatgpt-head" },
      h(
        "div",
        { class: "chatgpt-head-copy" },
        h("h2", {}, h("span", { text: "Usar seu plano ChatGPT" })),
        h("div", {
          class: "hint",
          text: "Conecte sua conta ChatGPT para conversar no chat usando o seu plano. As credenciais ficam no cofre do sistema.",
        }),
      ),
      add,
    ),
    body,
  );
  let status = initial;
  let error = initialError;
  let notice = "";
  let busy = false;
  let lastAnnouncedError = "";
  let lastAnnouncedNotice = "";
  const signOutConfirm = createInlineConfirmScope();

  add.addEventListener("click", () => void signIn());

  const draw = () => {
    clear(body);
    add.disabled = busy;
    add.textContent = busy
      ? "Aguardando o navegador…"
      : "Continuar com ChatGPT";
    if (error) {
      body.append(
        alertBanner({
          class: "notice err",
          text: error,
          silent: error === lastAnnouncedError,
        }),
      );
    }
    lastAnnouncedError = error ?? "";
    if (notice) {
      body.append(
        statusBanner({
          class: "notice ok",
          text: notice,
          silent: notice === lastAnnouncedNotice,
        }),
      );
    }
    lastAnnouncedNotice = notice;
    const accounts = status?.accounts ?? [];
    add.classList.toggle("primary", accounts.length === 0);
    if (accounts.length > 0) {
      const list = h("div", { class: "chatgpt-accounts" });
      for (const account of accounts) {
        const state = !account.connected
          ? "Sessão desconectada"
          : account.planEnabled
            ? account.active
              ? "Conta ativa no chat"
              : "Autorização do plano confirmada"
            : "Conectada, sem autorização para usar o plano";
        const dotClass = !account.connected
          ? "chatgpt-dot off"
          : account.planEnabled
            ? account.active && currentSettings().chatProvider === "chatgpt"
              ? "chatgpt-dot ok"
              : "chatgpt-dot ready"
            : "chatgpt-dot warn";
        const actions = h("div", { class: "chatgpt-account-actions" });
        if (account.connected && account.planEnabled && account.active) {
          const inUse = currentSettings().chatProvider === "chatgpt";
          const useInChat = h("button", {
            class: inUse ? "chatgpt-inuse-btn" : "primary",
            text: inUse ? "Em uso" : "Usar no chat",
          }) as HTMLButtonElement;
          useInChat.disabled = busy || inUse;
          useInChat.addEventListener(
            "click",
            () =>
              void run(async () => {
                currentSettings().chatProvider = "chatgpt";
                await save();
                onUpdated?.();
              }),
          );
          actions.append(useInChat);
        }
        if (account.connected && account.planEnabled && !account.active) {
          const use = h("button", {
            text: "Usar esta conta",
          }) as HTMLButtonElement;
          use.disabled = busy;
          use.addEventListener(
            "click",
            () =>
              void run(async () => {
                status = await Bridge.chatGptActivate(account.profileId);
              }),
          );
          actions.append(use);
        }
        const reconnect = h("button", {
          text: account.connected ? "Reautorizar" : "Conectar novamente",
        }) as HTMLButtonElement;
        reconnect.disabled = busy;
        reconnect.addEventListener(
          "click",
          () => void signIn(account.profileId),
        );
        actions.append(reconnect);
        const confirmHost = h("div", { class: "hub-confirm-slot" });
        if (account.connected) {
          const signOut = h("button", {
            class: "danger",
            text: "Sair",
          }) as HTMLButtonElement;
          signOut.disabled = busy;
          wireDestructiveAction(signOut, {
            scope: signOutConfirm,
            host: confirmHost,
            message: `Sair da conta ${account.label} neste computador? As credenciais saem do cofre deste computador.`,
            confirmLabel: "Sair da conta",
            onConfirm: () => endSession(account.profileId),
          });
          actions.append(signOut);
        }
        list.append(
          h(
            "div",
            { class: "chatgpt-account-row" },
            h(
              "div",
              { class: "chatgpt-account-meta" },
              h("span", { class: dotClass, "aria-hidden": "true" }),
              h(
                "div",
                { class: "chatgpt-account-text" },
                h("strong", { text: account.label }),
                h("span", { class: "hint", text: state }),
              ),
            ),
            actions,
          ),
          confirmHost,
        );
      }
      body.append(list);
    }
  };

  async function run(action: () => Promise<void>) {
    busy = true;
    error = null;
    notice = "";
    draw();
    try {
      await action();
      status = await Bridge.chatGptStatus();
    } catch (err) {
      error = userErrorText(
        err,
        "Não foi possível atualizar a conta do ChatGPT.",
        { context: "settings.chatgpt.run" },
      );
    } finally {
      busy = false;
      draw();
    }
  }

  async function signIn(profileId?: string) {
    busy = true;
    error = null;
    notice =
      "Conclua o login na janela do navegador. O Lumen não recebe sua senha.";
    draw();
    try {
      status = await Bridge.chatGptSignIn(profileId);
      notice = "Conta conectada e salva no cofre do sistema.";
    } catch (err) {
      error = userErrorText(
        err,
        "Não foi possível conectar sua conta do ChatGPT.",
        { context: "settings.chatgpt.signIn" },
      );
      notice = "";
    } finally {
      busy = false;
      draw();
    }
  }

  async function endSession(profileId: string) {
    busy = true;
    error = null;
    notice = "";
    draw();
    try {
      const result = await Bridge.chatGptSignOut(profileId);
      status = await Bridge.chatGptStatus();
      const anyActive = Boolean(
        status?.accounts?.some((a) => a.connected && a.planEnabled),
      );
      let voltouParaAnthropic = false;
      if (!anyActive && currentSettings().chatProvider === "chatgpt") {
        currentSettings().chatProvider = "anthropic";
        await save();
        voltouParaAnthropic = true;
      }
      const resultado = result.localCleared
        ? result.remoteRevoked
          ? "Sessão encerrada e revogada."
          : "Conta desconectada deste computador. O ChatGPT não confirmou a desconexão; para garantir, remova o Lumen nas configurações da sua conta ChatGPT."
        : "Não foi possível confirmar a limpeza local das credenciais. Confira o estado da conta antes de continuar.";
      notice = voltouParaAnthropic
        ? `${resultado} O chat voltou para o Claude (Anthropic), porque não há conta ChatGPT ativa.`
        : resultado;
    } catch (err) {
      error = userErrorText(
        err,
        "Não foi possível encerrar a sessão do ChatGPT.",
        { context: "settings.chatgpt.signOut" },
      );
    } finally {
      busy = false;
      draw();
    }
  }

  registerView?.(draw);
  draw();
  return section;
}
