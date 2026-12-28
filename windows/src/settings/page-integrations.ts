// Notch Settings -> Integrations page (lazy-loaded).

import { AVISOS_WINDOWS_ID } from "../core/avisos-windows-id";
import {
  Bridge,
  GoogleBridge,
  onEvent,
  type GoogleStatus,
} from "../core/bridge";
import {
  alertBanner,
  announce,
  fieldErrorSlot,
  statusBanner,
} from "../core/live-region";
import { userErrorBanner, userErrorText } from "../core/user-error";
import { availablePills } from "../core/pills";
import { WHATSAPP_ID } from "../core/whatsapp";
import { googleWizard } from "../hub/conectar";
import { anchor, createInlineConfirmScope } from "../hub/ui";
import { LUMEN_WINDOWS, N_, t } from "../i18n/runtime";
import { clear, disclosureButton, h } from "../views/dom";
import { colorDot } from "./colors";
import {
  declaredChanged,
  KEY_STORE,
  MAX_ACTIVE,
  pickColor,
  save,
  settingsState,
  toggle,
} from "./context";
import {
  labeledRow,
  redrawSection,
  setStatusDot,
  setSwitch,
  statusDot,
  wireDestructiveAction,
} from "./parts";

const STORED_PLACEHOLDER = () => `••••••••  ${t("(stored)")}`;

// ── Integrations section ──────────────────────────────────────────────────────

interface IntegrationDef {
  id: string;
  name: string;
  color: string;
  /** Credential Manager keys, in the order they are shown. */
  fields: {
    key: string;
    label: string;
    placeholder: string;
    secret: boolean;
  }[];
  /** What the key needs, shown under its field. */
  hint?: string;
}

const INTEGRATIONS: IntegrationDef[] = [
  {
    id: "integration_stripe",
    name: "Stripe",
    color: "var(--brand-stripe)",
    fields: [
      {
        key: "stripe-api-key",
        label: N_("Secret key"),
        placeholder: "sk_live_…",
        secret: true,
      },
    ],
  },
  {
    id: "integration_github",
    name: "GitHub",
    color: "var(--red)",
    fields: [
      {
        key: "github-token",
        label: N_("Token"),
        placeholder: "ghp_…",
        secret: true,
      },
      {
        key: "github-pr-token",
        label: N_("Optional token for draft PRs"),
        placeholder: "github_pat_…",
        secret: true,
      },
    ],
    hint: N_(
      "Classic token with the repo scope, or fine-grained with read access to Pull requests, Commit statuses and Actions.",
    ),
  },
  {
    id: "integration_gitlab",
    name: "GitLab",
    color: "var(--brand-gitlab)",
    fields: [
      {
        key: "gitlab-url",
        label: N_("Instance URL"),
        placeholder: "https://gitlab.com",
        secret: false,
      },
      {
        key: "gitlab-token",
        label: N_("Token"),
        placeholder: "glpat-…",
        secret: true,
      },
    ],
    hint: N_("Personal access token with read_api and read_user scopes."),
  },
  {
    id: "integration_gitea",
    name: "Gitea",
    color: "var(--brand-gitea)",
    fields: [
      {
        key: "gitea-url",
        label: N_("Instance URL"),
        placeholder: "https://gitea.example.com",
        secret: false,
      },
      {
        key: "gitea-token",
        label: N_("Token"),
        placeholder: "…",
        secret: true,
      },
    ],
  },
  {
    id: "integration_vercel",
    name: "Vercel",
    color: "var(--ink)",
    fields: [
      {
        key: "vercel-token",
        label: N_("Token"),
        placeholder: "…",
        secret: true,
      },
    ],
  },
  {
    id: "integration_resend",
    name: "Resend",
    color: "var(--green)",
    fields: [
      {
        key: "resend-api-key",
        label: N_("API key"),
        placeholder: "re_…",
        secret: true,
      },
    ],
  },
  {
    id: "integration_notion",
    name: "Notion",
    color: "var(--brand-notion)",
    fields: [
      {
        key: "notion-api-key",
        label: N_("Integration token"),
        placeholder: "ntn_…",
        secret: true,
      },
    ],
  },
  {
    id: "integration_calcom",
    name: "Cal.com",
    color: "var(--brand-calcom)",
    fields: [
      {
        key: "calcom-api-key",
        label: N_("API key"),
        placeholder: "cal_…",
        secret: true,
      },
    ],
  },
  // Nothing to enter: Spotify is read from the OS (src-tauri/src/spotify.rs).
  {
    id: "integration_spotify",
    name: "Spotify",
    color: "var(--brand-spotify)",
    fields: [],
  },
  // Nothing to enter either: read from the web app's or the client's media session.
  {
    id: "integration_youtubemusic",
    name: "YouTube Music",
    color: "var(--brand-youtube)",
    fields: [],
  },
  // Qualquer player: segue a sessão de mídia atual do Windows (src-tauri/src/music.rs).
  {
    id: "integration_player",
    name: "Player de música",
    color: "var(--hub-accent)",
    fields: [],
  },
];

function formatGoogleTimestamp(iso: string | null): string {
  if (!iso) return "Nunca";
  const parsed = new Date(iso);
  if (Number.isNaN(parsed.getTime())) return iso;
  return parsed.toLocaleString("pt-BR");
}

export function googleSection(
  initial: GoogleStatus | null,
  initialError: string | null,
): HTMLElement {
  const body = h("div", { class: "stack-10" });
  const section = h(
    "section",
    {},
    h("h2", {}, h("span", { text: "Google (Drive e Calendar)" })),
    h("div", {
      class: "hint",
      text: "Credenciais próprias do seu projeto no Google Cloud (uso pessoal) guardadas apenas no cofre do sistema. O backup do PC usa a subpasta isolada Segunda Mente/Lumen-PC e eventos no Calendar nunca convidam terceiros.",
    }),
    body,
  );

  let status = initial;
  let error = initialError;
  let notice = "";
  let busy = false;
  let wizardOpen = false;
  let credentialOpen = false;
  const restoreConfirm = createInlineConfirmScope();
  const markBusy = (el: HTMLElement) => {
    if (busy) el.setAttribute("aria-busy", "true");
  };
  const wizard = googleWizard(
    (text, onclick, kind = "") => {
      const b = h("button", {
        class: kind === "primary" ? "primary" : "",
        text,
      });
      b.addEventListener("click", onclick);
      return b as HTMLButtonElement;
    },
    (next) => {
      if (next.connected) {
        status = next;
        draw();
      }
    },
  );

  async function runAction(
    fn: () => Promise<void>,
    opts: { fallbackFocusKey?: string } = {},
  ) {
    if (busy) return;
    busy = true;
    error = null;
    notice = "";
    draw(opts);
    try {
      await fn();
      status = await GoogleBridge.status();
    } catch (err) {
      error = userErrorText(
        err,
        "Não foi possível concluir a ação na conta Google.",
        { context: "settings.integrations.googleAction" },
      );
    } finally {
      busy = false;
      draw(opts);
    }
  }

  const draw = (opts: { fallbackFocusKey?: string } = {}) => {
    restoreConfirm.close(false);
    redrawSection(
      body,
      () => {
        if (!status) {
          const retry = h("button", {
            "data-focus-key": "google-retry",
            text: "Recarregar status Google",
          });
          markBusy(retry);
          retry.addEventListener("click", () => {
            if (busy) return;
            void runAction(
              async () => {
                status = await GoogleBridge.status();
              },
              { fallbackFocusKey: "google-save-cfg" },
            );
          });
          body.append(h("div", { class: "row" }, retry));
          if (error)
            body.append(alertBanner({ class: "notice err", text: error }));
          return;
        }

        // 0) O assistente passo a passo (só cliques), o mesmo da página Agenda do Hub
        if (!status.connected) {
          const toggleWizard = disclosureButton({
            expanded: wizardOpen,
            controls: wizardOpen ? wizard.el : null,
            controlsIdPrefix: "google-wizard",
            attrs: {
              class: status.configured ? "" : "primary",
              "data-focus-key": "google-wizard-toggle",
            },
            text: wizardOpen
              ? "Fechar o assistente"
              : "Conectar com passo a passo",
            onClick: () => {
              if (busy) return;
              wizardOpen = !wizardOpen;
              if (wizardOpen) void wizard.start();
              draw();
            },
          });
          markBusy(toggleWizard);
          body.append(h("div", { class: "row" }, toggleWizard));
          if (wizardOpen) body.append(wizard.el);
        }

        // 1) Client ID / JSON OAuth do projeto Google Cloud próprio
        const clientInput = h("textarea", {
          rows: "2",
          "data-focus-key": "google-client-id",
          placeholder: status.configured
            ? `Client ID salvo (${status.clientIdPreview ?? ""}) — cole outro Client ID ou JSON para substituir`
            : "Cole seu Client ID (.apps.googleusercontent.com) ou o JSON OAuth baixado do Google Cloud Console",
          spellcheck: "false",
          class: "field-textarea",
        }) as HTMLTextAreaElement;
        const secretInput = h("input", {
          type: "password",
          class: "field-grow",
          "data-focus-key": "google-client-secret",
          placeholder: status.hasClientSecret
            ? STORED_PLACEHOLDER()
            : "Client Secret (opcional se já vier no JSON)",
          autocomplete: "off",
          spellcheck: "false",
        }) as HTMLInputElement;
        const clientErrorSlot = fieldErrorSlot({
          idPrefix: "google-client-err",
          class: "notice err",
        });

        const saveCfgBtn = h("button", {
          class: status.configured ? "" : "primary",
          "data-focus-key": "google-save-cfg",
          text: "Salvar credencial",
        });
        markBusy(saveCfgBtn);
        saveCfgBtn.addEventListener("click", () => {
          if (busy) return;
          const raw = clientInput.value.trim();
          if (!raw) {
            clientErrorSlot.show(
              "Informe o Client ID ou cole o JSON OAuth do Google Cloud.",
              {
                controls: clientInput,
                focusFirst: true,
                clearOnInput: true,
                force: true,
              },
            );
            return;
          }
          clientErrorSlot.clear();
          void runAction(
            async () => {
              status = await GoogleBridge.saveClientConfig(
                raw,
                secretInput.value.trim() || null,
              );
              notice = "Credencial Google salva no Credential Manager.";
            },
            { fallbackFocusKey: "google-save-cfg" },
          );
        });

        const clearCfgConfirmHost = h("div", {});
        const clearCfgBtn = status.configured
          ? (h("button", {
              class: "danger",
              "data-focus-key": "google-clear-cfg",
              text: "Limpar credencial",
            }) as HTMLButtonElement)
          : null;
        if (clearCfgBtn) {
          markBusy(clearCfgBtn);
          wireDestructiveAction(clearCfgBtn, {
            scope: restoreConfirm,
            host: clearCfgConfirmHost,
            message:
              "Remover a credencial OAuth e encerrar a sessão Google salva no cofre?",
            confirmLabel: "Limpar credencial",
            ariaDisabled: true,
            onConfirm: async () => {
              if (busy) return;
              await runAction(
                async () => {
                  status = await GoogleBridge.clearClientConfig();
                  notice = "Credencial e sessão Google removidas do cofre.";
                },
                { fallbackFocusKey: "google-save-cfg" },
              );
            },
          });
        }

        const credential = [
          h(
            "div",
            { class: "row-inline-wrap" },
            statusDot(status.configured),
            h("strong", {
              text: status.configured
                ? "Projeto OAuth configurado"
                : "Projeto OAuth ainda não configurado",
            }),
            status.clientIdPreview
              ? h("span", { class: "hint", text: status.clientIdPreview })
              : null,
          ),
          labeledRow("Client ID ou JSON OAuth", clientInput, {
            rowClass: "row row-top",
          }),
          clientErrorSlot.el,
          labeledRow("Client Secret (opcional)", secretInput, {
            extra: [saveCfgBtn, clearCfgBtn],
          }),
          clearCfgConfirmHost,
        ];
        if (status.connected) {
          // Conta já conectada: a credencial só interessa a quem vai trocá-la.
          const box = h(
            "details",
            {},
            h("summary", {
              class: "hint",
              "data-focus-key": "google-credential-toggle",
              text: "Credencial do Google Cloud",
            }),
            h("div", { class: "stack-12 stack-top-12" }, ...credential),
          ) as HTMLDetailsElement;
          box.open = credentialOpen;
          box.addEventListener("toggle", () => {
            credentialOpen = box.open;
          });
          body.append(box);
        } else {
          body.append(...credential);
        }

        // 2) Autenticação PKCE
        const authRow = h("div", {
          class: "row-inline-wrap divider-top",
        });
        authRow.append(
          statusDot(status.connected),
          h("strong", {
            text: status.connected
              ? `Conectada${status.email ? `: ${status.email}` : ""}`
              : "Desconectada",
          }),
        );
        if (status.displayName) {
          authRow.append(
            h("span", { class: "hint", text: `(${status.displayName})` }),
          );
        }
        if (!status.connected) {
          const signInBtn = h("button", {
            class: "primary",
            "data-focus-key": "google-auth-toggle",
            text: busy ? "Aguardando login no navegador…" : "Entrar com Google",
          });
          signInBtn.disabled = !status.configured;
          markBusy(signInBtn);
          signInBtn.addEventListener("click", () => {
            if (busy) return;
            void runAction(
              async () => {
                status = await GoogleBridge.signIn();
                notice = "Conta Google conectada via OAuth PKCE.";
              },
              { fallbackFocusKey: "google-auth-toggle" },
            );
          });
          authRow.append(signInBtn);
        } else {
          const signOutBtn = h("button", {
            "data-focus-key": "google-auth-toggle",
            text: "Sair da conta Google",
          });
          markBusy(signOutBtn);
          signOutBtn.addEventListener("click", () => {
            if (busy) return;
            void runAction(
              async () => {
                status = await GoogleBridge.signOut();
                notice = "Sessão Google encerrada.";
              },
              { fallbackFocusKey: "google-auth-toggle" },
            );
          });
          authRow.append(signOutBtn);
        }
        body.append(authRow);

        // 3) Backup semanal e restauração no Google Drive (`Segunda Mente/Lumen-PC`)
        const driveBox = h("div", { class: "stack-8 divider-top" });
        const backupSwitch = toggle(status.weeklyBackupEnabled, (enabled) => {
          if (busy) {
            setSwitch(backupSwitch, status?.weeklyBackupEnabled ?? false);
            return;
          }
          void runAction(
            async () => {
              status = await GoogleBridge.setWeeklyBackup(enabled);
              notice = enabled
                ? "Backup semanal no Google Drive ativado."
                : "Backup semanal automático desativado.";
            },
            { fallbackFocusKey: "google-weekly-backup" },
          );
        });
        backupSwitch.setAttribute("data-focus-key", "google-weekly-backup");
        markBusy(backupSwitch);
        driveBox.append(
          labeledRow("Backup semanal automático", backupSwitch),
          h("div", {
            class: "hint",
            text: `Destino no Drive: ${status.driveFolder} · Último backup: ${formatGoogleTimestamp(status.lastBackupAt)} · Última restauração: ${formatGoogleTimestamp(status.lastRestoreAt)}`,
          }),
        );

        if (status.lastBackupError) {
          driveBox.append(
            alertBanner({
              class: "notice err",
              text: `Último erro de backup: ${userErrorText(
                status.lastBackupError,
                "Não foi possível concluir o backup automático do Google Drive.",
                {
                  context: "settings.integrations.googleBackupError",
                  silent: true,
                },
              )}`,
            }),
          );
        }

        if (status.connected) {
          const backupBtn = h("button", {
            "data-focus-key": "google-backup-now",
            text: busy ? "Processando…" : "Fazer backup agora",
          });
          markBusy(backupBtn);
          backupBtn.addEventListener("click", () => {
            if (busy) return;
            void runAction(
              async () => {
                const summary = await GoogleBridge.backupNow();
                notice = `Backup enviado para ${summary.driveFolder} (${summary.notesCount} notas).`;
              },
              { fallbackFocusKey: "google-backup-now" },
            );
          });

          const restoreConfirmHost = h("div", {
            class: "hub-confirm-slot",
          });
          const restoreBtn = h("button", {
            "data-focus-key": "google-restore",
            text: "Restaurar backup",
          });
          markBusy(restoreBtn);
          restoreBtn.addEventListener("click", () => {
            if (busy) return;
            restoreConfirm.open({
              message:
                "Atenção: isso substituirá tarefas, notas (.json), personas e preferências pelos dados do Drive (um backup local de segurança será gravado antes).",
              trigger: restoreBtn,
              host: restoreConfirmHost,
              confirmLabel: "Confirmar restauração",
              cancelLabel: "Cancelar",
              className: "notice warn",
              onConfirm: () => {
                restoreBtn.focus();
                return runAction(
                  async () => {
                    const res = await GoogleBridge.restoreBackup();
                    notice = `Backup de ${formatGoogleTimestamp(res.backupCreatedAt)} restaurado (${res.notesRestored} notas). Snapshot pré-restauração salvo.`;
                  },
                  { fallbackFocusKey: "google-restore" },
                );
              },
            });
          });

          driveBox.append(
            h("div", { class: "row" }, backupBtn, restoreBtn),
            restoreConfirmHost,
          );
        }

        body.append(driveBox);
        if (error)
          body.append(alertBanner({ class: "notice err", text: error }));
        if (notice) body.append(statusBanner({ class: "hint", text: notice }));
      },
      opts.fallbackFocusKey ? { fallbackFocusKey: opts.fallbackFocusKey } : {},
    );
  };

  draw();
  let disposed = false;
  let eventSeq = 0;
  const unlisteners: (() => void)[] = [];
  const safeUnlisten = (off: (() => void) | null) => {
    if (!off) return;
    try {
      void Promise.resolve(off()).catch(() => {});
    } catch {
      // Ignore unlisten failures if the event plugin was already torn down.
    }
  };
  const dispose = () => {
    if (disposed) return;
    disposed = true;
    restoreConfirm.close(false);
    const pending = unlisteners.splice(0, unlisteners.length);
    for (const off of pending) safeUnlisten(off);
  };
  settingsState.pageCleanups.push(dispose);

  const registerListener = (pending: Promise<() => void>) => {
    void pending.then((off) => {
      if (disposed) {
        safeUnlisten(off);
      } else {
        unlisteners.push(off);
      }
    });
  };

  registerListener(
    onEvent<string>("google-backup-failed", (rawErr) => {
      if (disposed) return;
      if (section.isConnected === false) {
        dispose();
        return;
      }
      const seq = ++eventSeq;
      const formatted = userErrorText(
        rawErr,
        "Não foi possível concluir o backup automático do Google Drive.",
        { context: "settings.integrations.googleBackupFailed" },
      );
      notice = "";
      if (status) {
        status = { ...status, lastBackupError: rawErr || formatted };
        error = null;
      } else {
        error = formatted;
      }
      draw();
      void GoogleBridge.status()
        .then((fresh) => {
          if (disposed || seq !== eventSeq) return;
          if (section.isConnected === false) {
            dispose();
            return;
          }
          status = fresh.lastBackupError
            ? fresh
            : { ...fresh, lastBackupError: rawErr || formatted };
          error = null;
          draw();
        })
        .catch(() => {});
    }),
  );

  registerListener(
    onEvent("google-backup-completed", () => {
      if (disposed) return;
      if (section.isConnected === false) {
        dispose();
        return;
      }
      const seq = ++eventSeq;
      error = null;
      void GoogleBridge.status()
        .then((fresh) => {
          if (disposed || seq !== eventSeq) return;
          if (section.isConnected === false) {
            dispose();
            return;
          }
          status = fresh;
          draw();
        })
        .catch(() => {});
    }),
  );

  return section;
}

export function integrationsSection(
  present: Record<string, boolean>,
): HTMLElement {
  const note = h("div", { class: "hint" });
  const list = h("div", { class: "stack-14" });

  function updateNote() {
    const used = settingsState.settings.activeIntegrations.length;
    note.textContent = t(
      "Pick up to {max} pills to show next to Mochi — {used}/{max} in use. Keys are stored in the {store}, never on disk.",
      { max: MAX_ACTIVE, used, store: KEY_STORE },
    );
  }
  settingsState.declaredViews.push(updateNote);

  const offered = new Set(availablePills().map((p) => p.id));
  for (const def of INTEGRATIONS.filter((d) => offered.has(d.id))) {
    const active = settingsState.settings.activeIntegrations.includes(def.id);
    const nameId = `settings-int-name-${def.id}`;
    const sw = h("button", {
      type: "button",
      role: "switch",
      class: active ? "switch on" : "switch",
      "aria-checked": active,
      "aria-labelledby": nameId,
    });
    sw.addEventListener("click", () => {
      const on = settingsState.settings.activeIntegrations.includes(def.id);
      if (on) {
        settingsState.settings.activeIntegrations =
          settingsState.settings.activeIntegrations.filter((x) => x !== def.id);
      } else {
        if (settingsState.settings.activeIntegrations.length >= MAX_ACTIVE) {
          announce(
            `Limite de ${MAX_ACTIVE} pílulas ativas atingido. Desative uma integração antes de ativar ${def.name}.`,
            { politeness: "polite" },
          );
          return;
        }
        settingsState.settings.activeIntegrations = [
          ...settingsState.settings.activeIntegrations,
          def.id,
        ];
      }
      setSwitch(sw, !on);
      declaredChanged();
    });

    const rows = h("div", { class: "stack-6 field-grow" });
    for (const field of def.fields) {
      rows.append(
        secretFieldRow(
          { ...field, label: t(field.label) },
          present,
          t("Save"),
          def.name,
        ),
      );
    }

    if (def.hint) rows.append(h("div", { class: "hint", text: t(def.hint) }));
    if (def.id === "integration_player") {
      const lyricsHint = h("div", {
        class: "hint",
        text: "Letra sincronizada do LRCLIB (lrclib.net), sem conta. Só com isto ligado o Lumen consulta a internet: envia o artista, o título e a duração da faixa. As letras ficam guardadas neste computador.",
      });
      rows.append(
        h("div", {
          class: "hint hint-top-5",
          text: "Segue o que está tocando no Windows, em qualquer player: navegador, YouTube Music, Apple Music, VLC…",
        }),
        labeledRow(
          "Mostrar letra",
          toggle(settingsState.settings.showLyrics, (v) => {
            settingsState.settings.showLyrics = v;
            void save();
          }),
          { labelClass: "label-compact", describedBy: lyricsHint },
        ),
        lyricsHint,
      );
    }
    if (def.id === "integration_spotify") {
      // As on the Mac's row: said only when there is no Spotify to launch.
      const hint = h("div", { class: "hint hint-top-5" });
      rows.append(hint);
      void Bridge.spotifyInstalled().then((ok) => {
        hint.textContent = ok === false ? t("Not installed") : "";
      });
    }

    list.append(
      h(
        "fieldset",
        { class: "integration-group" },
        h("legend", { id: nameId, text: def.name }),
        h(
          "div",
          { class: "integration-body" },
          h(
            "div",
            { class: "integration-controls" },
            sw,
            colorDot(
              def,
              "",
              () => settingsState.settings.pillColors,
              pickColor,
            ),
          ),
          rows,
        ),
      ),
    );
  }

  updateNote();
  return anchor(
    "integrations.all",
    h(
      "section",
      {},
      h("h2", {}, h("span", { text: t("Integrations") })),
      note,
      list,
    ),
  );
}

// Ponte do Orbit com a placa pelo relay (src-tauri/src/orbit/ponte.rs). Só pt-BR (D-053.7).
const PONTE_ORBIT_FIELDS: IntegrationDef["fields"] = [
  {
    key: "orbit-ponte-relay-url",
    label: "Relay (URL)",
    placeholder: "https://…/v1/orbit/sua-sala",
    secret: false,
  },
  {
    key: "orbit-ponte-relay-key",
    label: "Chave do relay",
    placeholder: "…",
    secret: true,
  },
  {
    key: "orbit-ponte-orbit-url",
    label: "Orbit (URL)",
    placeholder: "http://127.0.0.1:8090",
    secret: false,
  },
  {
    key: "orbit-ponte-orbit-key",
    label: "Chave do Orbit",
    placeholder: "orbd_…",
    secret: true,
  },
];

export function secretFieldRow(
  field: IntegrationDef["fields"][number],
  present: Record<string, boolean>,
  saveLabel = "Salvar",
  serviceName?: string,
): HTMLElement {
  const storedPlaceholder = () =>
    field.secret ? STORED_PLACEHOLDER() : t("(stored)");
  const input = h("input", {
    type: field.secret ? "password" : "text",
    class: "field-grow",
    placeholder: present[field.key] ? storedPlaceholder() : field.placeholder,
    autocomplete: "off",
    spellcheck: "false",
  }) as HTMLInputElement;
  const saveAriaLabel = serviceName
    ? `${saveLabel} ${serviceName} — ${field.label}`
    : `${saveLabel} ${field.label}`;
  const saveBtn = h("button", {
    type: "button",
    text: saveLabel,
    "aria-label": saveAriaLabel,
  });
  const dotEl = statusDot(present[field.key] ?? false);
  const errorSlot = h("div", { class: "stack" });
  let saving = false;

  const saveSecret = async () => {
    if (saving) return;
    saving = true;
    saveBtn.setAttribute("aria-busy", "true");
    clear(errorSlot);
    const value = input.value.trim();
    try {
      await Bridge.secretSet(field.key, value);
      present[field.key] = value.length > 0;
      input.value = "";
      input.placeholder = value ? storedPlaceholder() : field.placeholder;
      setStatusDot(dotEl, value.length > 0);
      errorSlot.append(
        statusBanner({
          class: "notice ok",
          text: value ? t("Saved. It never touches disk.") : t("Key removed."),
        }),
      );
    } catch (err) {
      setStatusDot(dotEl, "error");
      errorSlot.append(
        userErrorBanner(err, {
          fallback: "Não foi possível salvar no cofre do sistema.",
          retryLabel: "Tentar de novo",
          onRetry: () => void saveSecret(),
          context: "settings.integrations.secretSet",
        }),
      );
    } finally {
      saving = false;
      saveBtn.removeAttribute("aria-busy");
    }
  };

  saveBtn.addEventListener("click", () => void saveSecret());
  return h(
    "div",
    { class: "stack-6" },
    labeledRow(field.label, input, {
      labelClass: "label-compact",
      extra: [saveBtn, dotEl],
    }),
    errorSlot,
  );
}

export function ponteOrbitSection(
  present: Record<string, boolean>,
): HTMLElement {
  const serviceName = "Ponte Orbit";
  const rows = h("div", { class: "stack-6" });
  for (const field of PONTE_ORBIT_FIELDS) {
    rows.append(secretFieldRow(field, present, "Salvar", serviceName));
  }
  const hint = h("div", {
    class: "hint",
    text: "Leva o Orbit à placa em qualquer rede, pela Cloudflare. Com os quatro campos salvos, o Lumen envia os dados do Orbit ao relay a cada 15 s e repassa as ações da placa. Os dados vão sem cifra para a sua conta da Cloudflare. Salvar um campo vazio desliga a ponte.",
  });
  return h(
    "section",
    {},
    h("h2", {}, h("span", { text: "Ponte do Orbit com a placa" })),
    hint,
    h(
      "fieldset",
      { class: "integration-group" },
      h("legend", { text: serviceName }),
      rows,
    ),
  );
}

/** WhatsApp (experimental), under the other integrations: its pill is turned on from its own switch. */
function whatsappSections(
  whatsappSection: typeof import("./whatsapp").whatsappSection | null,
  whatsappPessoalSection: typeof import("./whatsapp-pessoal").whatsappPessoalSection,
): HTMLElement[] {
  if (!whatsappSection || !availablePills().some((p) => p.id === WHATSAPP_ID))
    return [whatsappPessoalSection({ toggle })];
  return [
    whatsappSection({
      toggle,
      maxPills: MAX_ACTIVE,
      pillActive: () =>
        settingsState.settings.activeIntegrations.includes(WHATSAPP_ID),
      setPill: (on) => {
        const has =
          settingsState.settings.activeIntegrations.includes(WHATSAPP_ID);
        if (
          on &&
          !has &&
          settingsState.settings.activeIntegrations.length < MAX_ACTIVE
        ) {
          settingsState.settings.activeIntegrations = [
            ...settingsState.settings.activeIntegrations,
            WHATSAPP_ID,
          ];
        } else if (!on && has) {
          settingsState.settings.activeIntegrations =
            settingsState.settings.activeIntegrations.filter(
              (x) => x !== WHATSAPP_ID,
            );
        } else {
          return;
        }
        declaredChanged();
      },
    }),
    whatsappPessoalSection({ toggle }),
  ];
}

/** Avisos do Windows: a pílula liga com a leitura, como a do WhatsApp. */
function avisosWindowsSections(
  avisosWindowsSection:
    | typeof import("./avisos-windows").avisosWindowsSection
    | null,
): HTMLElement[] {
  if (
    !avisosWindowsSection ||
    !availablePills().some((p) => p.id === AVISOS_WINDOWS_ID)
  )
    return [];
  return [
    avisosWindowsSection({
      toggle,
      pillActive: () =>
        settingsState.settings.activeIntegrations.includes(AVISOS_WINDOWS_ID),
      setPill: (on) => {
        const has =
          settingsState.settings.activeIntegrations.includes(AVISOS_WINDOWS_ID);
        if (
          on &&
          !has &&
          settingsState.settings.activeIntegrations.length < MAX_ACTIVE
        ) {
          settingsState.settings.activeIntegrations = [
            ...settingsState.settings.activeIntegrations,
            AVISOS_WINDOWS_ID,
          ];
        } else if (!on && has) {
          settingsState.settings.activeIntegrations =
            settingsState.settings.activeIntegrations.filter(
              (x) => x !== AVISOS_WINDOWS_ID,
            );
        } else {
          return;
        }
        declaredChanged();
      },
    }),
  ];
}

// ── General section ───────────────────────────────────────────────────────────

export async function buildIntegrationsPage(
  container: HTMLElement,
): Promise<(() => HTMLElement[]) | null> {
  const keys = [
    "stripe-api-key",
    "github-token",
    "github-pr-token",
    "gitlab-url",
    "gitlab-token",
    "gitea-url",
    "gitea-token",
    "vercel-token",
    "resend-api-key",
    "notion-api-key",
    "calcom-api-key",
    ...PONTE_ORBIT_FIELDS.map((f) => f.key),
  ];
  const hasWhatsAppPill = availablePills().some((p) => p.id === WHATSAPP_ID);
  const hasAvisosPill = availablePills().some(
    (p) => p.id === AVISOS_WINDOWS_ID,
  );
  const [
    presentEntries,
    google,
    githubMod,
    whatsappMod,
    whatsappPessoalMod,
    avisosMod,
  ] = await Promise.all([
    Promise.all(
      keys.map(
        async (k) => [k, (await Bridge.secretPresent(k)) ?? false] as const,
      ),
    ),
    LUMEN_WINDOWS
      ? GoogleBridge.status()
          .then((status) => ({
            status,
            error: null as string | null,
          }))
          .catch((err) => ({
            status: null as GoogleStatus | null,
            error: userErrorText(
              err,
              "Não foi possível verificar o status da conta Google.",
              { context: "settings.integrations.googleStatus" },
            ),
          }))
      : Promise.resolve({
          status: null as GoogleStatus | null,
          error: null as string | null,
        }),
    LUMEN_WINDOWS ? import("./github-conta") : Promise.resolve(null),
    hasWhatsAppPill ? import("./whatsapp") : Promise.resolve(null),
    import("./whatsapp-pessoal"),
    hasAvisosPill ? import("./avisos-windows") : Promise.resolve(null),
  ]);
  if (settingsState.root !== container) return null;
  const present: Record<string, boolean> = Object.fromEntries(presentEntries);
  return () => [
    ...(LUMEN_WINDOWS ? [googleSection(google.status, google.error)] : []),
    ...(githubMod ? [githubMod.githubContaSection()] : []),
    integrationsSection(present),
    ponteOrbitSection(present),
    ...whatsappSections(
      whatsappMod?.whatsappSection ?? null,
      whatsappPessoalMod.whatsappPessoalSection,
    ),
    ...avisosWindowsSections(avisosMod?.avisosWindowsSection ?? null),
  ];
}
