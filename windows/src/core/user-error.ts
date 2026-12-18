// Normalizador compartilhado de erros de interface (Hub, Configurações, Painel Grande e Ilha).
//
// Converte erros brutos do backend Rust / SO / rede em orientações calmas em pt-BR,
// registra o erro sanitizado no log diagnóstico local (console.error + Bridge.log)
// e oferece banner acessível com botão opcional de nova tentativa e "Detalhes técnicos" recolhido.

import {
  type Child,
  disclosureButton,
  h,
  setExpanded,
  svg,
} from "../views/dom";
import { Bridge, IS_TAURI } from "./bridge";
import { alertBanner, announce, type LiveBannerSlot } from "./live-region";

export type UserErrorCategory =
  | "timeout"
  | "unreachable"
  | "secure_storage"
  | "permission"
  | "parse"
  | "adb"
  | "oauth"
  | "network"
  | "unknown";

export interface UserError {
  /** Mensagem principal em pt-BR simples (sem jargão técnico). */
  message: string;
  /** Orientação prática de recuperação em pt-BR (opcional). */
  hint?: string;
  /** Texto único compacto para barras de status, Ilha e avisos rápidos. */
  text: string;
  /** Detalhe técnico sanitizado para a seção recolhida "Detalhes técnicos". */
  detail: string;
  /** Categoria técnica reconhecida. */
  category: UserErrorCategory;
}

export interface FormatUserErrorOptions {
  /** Dica de recuperação específica do domínio caso nenhuma regra mais específica se aplique. */
  hint?: string;
  /** Identificador de contexto para o log diagnóstico local. */
  context?: string;
  /** Não gravar no log diagnóstico (uso restrito a testes/prévias puras). */
  silent?: boolean;
}

export interface UserErrorBannerOptions extends FormatUserErrorOptions {
  /** Mensagem principal de fallback específica do domínio (obrigatória). */
  fallback: string;
  /** Classes CSS extras no contêiner do banner. */
  class?: string;
  /** Rótulo do botão de nova tentativa (padrão: "Tentar novamente"). */
  retryLabel?: string;
  /** Ação de nova tentativa. Quando omitida, o botão não aparece. */
  onRetry?: () => void;
  /** Quando true, omite o controle expansível "Detalhes técnicos" (ex.: espaços compactos). */
  compact?: boolean;
  /** Não anunciar no leitor de tela (ex.: redesenho com erro já anunciado). */
  silentAnnounce?: boolean;
  /** Chave de deduplicação para anúncios de leitor de tela. */
  dedupeKey?: string;
}

export interface UserErrorSlotOptions extends FormatUserErrorOptions {
  /** Mensagem principal de fallback específica do domínio (obrigatória). */
  fallback: string;
  /** Classe CSS aplicada ao slot. */
  class?: string;
  /** Rótulo do botão de nova tentativa (padrão: "Tentar novamente"). */
  retryLabel?: string;
  /** Ação de nova tentativa. */
  onRetry?: () => void;
  /** Quando true, exibe apenas texto compacto sem "Detalhes técnicos". */
  compact?: boolean;
  /** Força reanúncio mesmo se o texto for igual ao anterior. */
  force?: boolean;
  /** Não anunciar no leitor de tela. */
  silentAnnounce?: boolean;
}

const ICON_CHEVRON_DOWN = "M6 9l6 6 6-6";
const MAX_DETAIL_LENGTH = 600;

function extractRawError(err: unknown): string {
  if (err == null) return "";
  if (typeof err === "string") return err.trim();
  if (err instanceof Error) return (err.message || err.name || "").trim();
  if (typeof err === "object" && "message" in err) {
    const msg = (err as { message?: unknown }).message;
    if (typeof msg === "string" && msg.trim()) return msg.trim();
  }
  return String(err).trim();
}

/**
 * Remove segredos óbvios (tokens OAuth, chaves de API, chaves privadas e senhas)
 * antes de gravar no log local ou exibir na seção recolhida "Detalhes técnicos".
 */
export function sanitizeErrorDetail(raw: string): string {
  const cleaned = raw
    .replace(/^Error:\s*/i, "")
    .replace(
      /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z0-9 ]*PRIVATE KEY-----/g,
      "[chave privada redigida]",
    )
    .replace(/\b(Bearer|Basic)\s+[A-Za-z0-9._\-+/=]{6,}/gi, "$1 [redigido]")
    .replace(/\bsk-(?:proj-|ant-)?[A-Za-z0-9_-]{8,}\b/g, "[chave redigida]")
    .replace(/\bAIza[0-9A-Za-z_-]{16,}\b/g, "[chave redigida]")
    .replace(/\bgh[pousr]_[A-Za-z0-9]{16,}\b/g, "[token redigido]")
    .replace(/\bgithub_pat_[A-Za-z0-9_]{16,}\b/g, "[token redigido]")
    .replace(/\bya29\.[0-9A-Za-z._-]{10,}\b/g, "[token redigido]")
    .replace(
      /\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\b/g,
      "[token redigido]",
    )
    .replace(
      /\b(access_token|refresh_token|id_token|client_secret|api_key|apikey|token|password|passwd|secret|private_key|relay_key|control_key|auth_key)\s*([:=])\s*(?:"[^"]*"|'[^']*'|[^\s"',;}{&]+)/gi,
      "$1$2[redigido]",
    )
    .replace(/\s+/g, " ")
    .trim();

  if (cleaned.length <= MAX_DETAIL_LENGTH) return cleaned;
  return `${cleaned.slice(0, MAX_DETAIL_LENGTH - 1)}…`;
}

function joinSentence(primary: string, secondary?: string): string {
  const head = primary.trim();
  const tail = secondary?.trim() ?? "";
  if (!tail) return head;
  if (!head) return tail;
  if (head === tail || head.includes(tail)) return head;
  const sep = /[.!?…]$/.test(head) ? " " : ". ";
  return `${head}${sep}${tail}`;
}

interface Classification {
  category: UserErrorCategory;
  hint: string;
}

function classifyError(raw: string): Classification | null {
  if (!raw) return null;

  // 1. OAuth / autenticação externa / chave de API ausente / cota
  if (
    /\bno\s+(?:api\s+)?key\b|\bmissing\s+(?:api\s+)?key\b|sem chave|chave de api|sem modelo de ia/i.test(
      raw,
    )
  ) {
    return {
      category: "oauth",
      hint: "Verifique a chave de API ou a conta conectada em Configurações e tente novamente.",
    };
  }
  if (/quota|insufficient_quota|billing|cr[eé]dit/i.test(raw)) {
    return {
      category: "oauth",
      hint: "O limite ou cota da conta foi atingido. Verifique seu plano ou provedor em Configurações e tente novamente.",
    };
  }
  if (/\baccess_denied\b|login google recusado/i.test(raw)) {
    return {
      category: "oauth",
      hint: "O acesso foi recusado. Confira as permissões da sua conta e tente entrar novamente.",
    };
  }
  if (
    /\binvalid_client\b|\binvalid_grant\b|troca de código|oauth|unauthorized|\bhttp\s*401\b|\b401\b/i.test(
      raw,
    )
  ) {
    return {
      category: "oauth",
      hint: "A autenticação expirou ou foi recusada. Reconecte sua conta nas configurações e tente novamente.",
    };
  }
  if (/\bstate\s+mismatch\b|\binvalid_state\b/i.test(raw)) {
    return {
      category: "oauth",
      hint: "A resposta de login não conferiu. Feche a aba do navegador e tente entrar novamente.",
    };
  }

  // 2. Armazenamento seguro / Cofre de Credenciais do Windows
  if (
    /no secure storage|credential manager|cofre de credenciais|keyring|credential locked|wincred|secret_store|keychain/i.test(
      raw,
    )
  ) {
    return {
      category: "secure_storage",
      hint: "Verifique se o Cofre de Credenciais do Windows está desbloqueado e tente novamente.",
    };
  }

  // 3. Timeouts (incluindo MailCraft)
  if (
    /tempo esgotado|timed?\s*out|\btimeout\b|deadline exceeded|\betimedout\b|expirou/i.test(
      raw,
    )
  ) {
    if (/mailcraft/i.test(raw)) {
      return {
        category: "timeout",
        hint: "O MailCraft não respondeu a tempo. Verifique se o Outlook ou o MailCraft está aberto e tente novamente.",
      };
    }
    return {
      category: "timeout",
      hint: "A operação demorou demais para responder. Verifique sua conexão e tente novamente.",
    };
  }

  // 4. Serviços locais inacessíveis (MailCraft, portas locais, loopback)
  if (/--control|canal de controle/i.test(raw)) {
    return {
      category: "unreachable",
      hint: "O MailCraft está aberto sem o canal de controle local. Reinicie o MailCraft com controle e tente novamente.",
    };
  }
  if (
    /mailcraft.*inacess[ií]vel|conex[ãa]o encerrada pelo mailcraft|auth\.challenge|chave de controle do mailcraft|json-?rpc.*mailcraft/i.test(
      raw,
    )
  ) {
    return {
      category: "unreachable",
      hint: "Não foi possível falar com o MailCraft. Verifique se o Outlook ou o MailCraft está aberto e tente novamente.",
    };
  }
  if (
    /cannot listen|address already in use|\beaddrinuse\b|\beconnrefused\b|connection refused|os error 10061|os error 10048|127\.0\.0\.1|::1|localhost:\d+/i.test(
      raw,
    )
  ) {
    return {
      category: "unreachable",
      hint: "O serviço local não respondeu ou a porta está ocupada. Reinicie o Lumen e tente novamente.",
    };
  }

  // 5. ADB / depuração USB
  if (
    /falha ao executar adb|\badb\b|depura[çc][ãa]o usb|device unauthorized|device offline|no devices\/emulators|run-as:/i.test(
      raw,
    )
  ) {
    if (/nenhum celular|no devices|not found/i.test(raw)) {
      return {
        category: "adb",
        hint: "Nenhum celular Android foi detectado. Conecte o cabo USB com a depuração USB ativada e tente novamente.",
      };
    }
    if (/unauthorized/i.test(raw)) {
      return {
        category: "adb",
        hint: "Autorize a depuração USB na tela do celular e tente novamente.",
      };
    }
    return {
      category: "adb",
      hint: "Não foi possível comunicar com o celular via ADB. Verifique o cabo USB e a depuração USB no aparelho.",
    };
  }

  // 6. Permissões de arquivo e sistema de arquivos
  if (
    /permission denied|permiss[ãa]o negada|access is denied|acesso negado|\beperm\b|\beacces\b|os error 5|read-only|somente leitura/i.test(
      raw,
    )
  ) {
    return {
      category: "permission",
      hint: "O sistema bloqueou o acesso ao arquivo. Verifique as permissões da pasta ou feche outros programas que estejam usando o arquivo.",
    };
  }
  if (/no space left|disk full|disco cheio|espa[çc]o insuficiente/i.test(raw)) {
    return {
      category: "permission",
      hint: "Não há espaço suficiente em disco. Libere espaço e tente novamente.",
    };
  }
  if (
    /could not save|file not found|\benoent\b|os error 2|cannot find the path|no such file/i.test(
      raw,
    )
  ) {
    return {
      category: "permission",
      hint: "Não foi possível gravar ou ler o arquivo local. Verifique se a pasta está acessível e tente novamente.",
    };
  }

  // 7. Erros de interpretação JSON / YAML
  if (
    /falha ao interpretar|json inv[áa]lido|invalid json|yaml inv[áa]lido|invalid yaml|malformed|unexpected token|\bserde\b|syntaxerror|parse error|eof while parsing|expected a map|expected value at line/i.test(
      raw,
    )
  ) {
    return {
      category: "parse",
      hint: "Os dados ou o arquivo de configuração estão em formato inválido. Verifique o arquivo ou restaure um backup e tente novamente.",
    };
  }

  // 8. Rede / conectividade externa
  if (
    /\bnetwork\b|\beconnreset\b|\benotfound\b|\bdns\b|fetch failed|\boffline\b|sem conex[ãa]o|\b502\b|\b503\b|\b504\b|ssl|tls|certificate/i.test(
      raw,
    )
  ) {
    return {
      category: "network",
      hint: "Verifique sua conexão com a internet e tente novamente.",
    };
  }

  return null;
}

function logDiagnosticError(
  detail: string,
  category: UserErrorCategory,
  context?: string,
): void {
  const tag = context ? `[user-error:${context}]` : "[user-error]";
  const line = `${tag} (${category}) ${detail || "(sem detalhe)"}`;
  try {
    console.error(line);
  } catch {
    // Ambientes sem console funcional não devem quebrar a UI.
  }
  if (IS_TAURI) {
    try {
      const pending = Bridge.log(line);
      if (pending && typeof pending.catch === "function") {
        void pending.catch(() => {});
      }
    } catch {
      // Falha ao registrar log não deve impedir a exibição do aviso ao usuário.
    }
  }
}

/**
 * Normaliza qualquer erro bruto em uma mensagem calma em pt-BR com orientação
 * prática, registrando o detalhe técnico sanitizado no log diagnóstico local.
 */
export function formatUserError(
  err: unknown,
  fallback: string,
  opts: FormatUserErrorOptions = {},
): UserError {
  const safeFallback =
    fallback.trim() || "Não foi possível concluir a operação. Tente novamente.";
  const raw = extractRawError(err);
  const detail = sanitizeErrorDetail(raw);
  const matched = classifyError(raw);
  const category: UserErrorCategory = matched?.category ?? "unknown";
  const hint = matched?.hint ?? opts.hint?.trim() ?? undefined;

  if (!opts.silent) {
    logDiagnosticError(detail, category, opts.context);
  }

  return {
    message: safeFallback,
    hint,
    text: joinSentence(safeFallback, hint),
    detail,
    category,
  };
}

/**
 * Versão compacta de `formatUserError` para slots de linha única
 * (Ilha Flutuante, avisos rápidos do Painel Grande e barras de status).
 */
export function userErrorText(
  err: unknown,
  fallback: string,
  opts: FormatUserErrorOptions = {},
): string {
  return formatUserError(err, fallback, opts).text;
}

function buildDetailsDisclosure(detail: string): {
  toggle: HTMLButtonElement;
  panel: HTMLElement;
} {
  const codeEl = h("pre", { class: "user-error-code", text: detail });
  const copyBtn = h("button", {
    type: "button",
    class: "user-error-copy-btn hit-target",
    text: "Copiar",
  }) as HTMLButtonElement;

  let copyResetTimer: ReturnType<typeof setTimeout> | null = null;
  copyBtn.addEventListener("click", () => {
    const clip = globalThis.navigator?.clipboard;
    if (clip && typeof clip.writeText === "function") {
      void clip.writeText(detail).catch(() => {});
    }
    copyBtn.textContent = "Copiado";
    if (copyResetTimer !== null) globalThis.clearTimeout(copyResetTimer);
    copyResetTimer = globalThis.setTimeout(() => {
      copyResetTimer = null;
      copyBtn.textContent = "Copiar";
    }, 1800);
    if (
      typeof copyResetTimer === "object" &&
      copyResetTimer !== null &&
      "unref" in copyResetTimer
    ) {
      (copyResetTimer as { unref(): void }).unref();
    }
  });

  const panel = h(
    "div",
    { class: "user-error-details", hidden: true },
    codeEl,
    h("div", { class: "user-error-details-actions" }, copyBtn),
  );

  const chevron = svg(ICON_CHEVRON_DOWN, 14, { stroke: 2 });
  chevron.classList.add("user-error-chevron");
  chevron.setAttribute("aria-hidden", "true");

  let expanded = false;
  const toggle = disclosureButton({
    expanded: false,
    controls: panel,
    controlsIdPrefix: "user-error-details",
    activeClass: "is-open",
    syncTarget: "hidden",
    attrs: { class: "user-error-toggle hit-target" },
    children: [h("span", { text: "Detalhes técnicos" }), chevron],
    onClick: () => {
      expanded = !expanded;
      setExpanded(toggle, expanded, {
        controls: panel,
        controlsIdPrefix: "user-error-details",
        activeClass: "is-open",
        syncTarget: "hidden",
      });
    },
  });

  return { toggle, panel };
}

function buildBannerChildren(
  formatted: UserError,
  opts: {
    retryLabel?: string;
    onRetry?: () => void;
    compact?: boolean;
  },
): Child[] {
  const copyChildren: Child[] = [
    h("p", { class: "user-error-title", text: formatted.message }),
  ];
  if (formatted.hint) {
    copyChildren.push(
      h("p", { class: "user-error-hint", text: formatted.hint }),
    );
  }
  const copyCol = h("div", { class: "user-error-copy" }, ...copyChildren);

  const actions: Child[] = [];
  if (opts.onRetry) {
    const onRetry = opts.onRetry;
    actions.push(
      h("button", {
        type: "button",
        class: "user-error-retry",
        text: opts.retryLabel ?? "Tentar novamente",
        onclick: () => onRetry(),
      }),
    );
  }

  let detailsPanel: HTMLElement | null = null;
  if (!opts.compact && formatted.detail) {
    const disclosure = buildDetailsDisclosure(formatted.detail);
    actions.push(disclosure.toggle);
    detailsPanel = disclosure.panel;
  }

  const mainRow = h(
    "div",
    { class: "user-error-main" },
    copyCol,
    actions.length > 0
      ? h("div", { class: "user-error-actions" }, ...actions)
      : null,
  );

  return detailsPanel ? [mainRow, detailsPanel] : [mainRow];
}

/**
 * Cria um banner de erro acessível (`role="alert"`, `aria-live="off"`) construído sobre
 * `alertBanner`, anunciando apenas a mensagem calma em pt-BR sem roubar o foco.
 */
export function userErrorBanner(
  err: unknown,
  opts: UserErrorBannerOptions,
): HTMLElement {
  const formatted = formatUserError(err, opts.fallback, {
    hint: opts.hint,
    context: opts.context,
    silent: opts.silent,
  });

  const classes = ["notice", "err", "user-error-banner", opts.class]
    .filter(Boolean)
    .join(" ");

  const children = buildBannerChildren(formatted, {
    retryLabel: opts.retryLabel,
    onRetry: opts.onRetry,
    compact: opts.compact,
  });

  const el = alertBanner(
    {
      class: classes,
      silent: true,
      ...(opts.dedupeKey ? { dedupeKey: opts.dedupeKey } : {}),
    },
    ...children,
  );

  if (!opts.silentAnnounce) {
    announce(formatted.text, { politeness: "assertive" });
  }

  return el;
}

/**
 * Exibe um erro normalizado dentro de um `LiveBannerSlot` existente, com botão
 * opcional de nova tentativa e seção recolhida "Detalhes técnicos" (salvo quando `compact: true`).
 */
export function showUserErrorInSlot(
  slot: LiveBannerSlot,
  err: unknown,
  opts: UserErrorSlotOptions,
): UserError {
  const formatted = formatUserError(err, opts.fallback, {
    hint: opts.hint,
    context: opts.context,
    silent: opts.silent,
  });

  if (opts.compact) {
    slot.show(formatted.text, {
      politeness: "assertive",
      class: opts.class,
      force: opts.force,
      silent: opts.silentAnnounce,
    });
    return formatted;
  }

  const classes = [opts.class, "user-error-banner"].filter(Boolean).join(" ");
  slot.show(formatted.text, {
    politeness: "assertive",
    class: classes,
    announcement: formatted.text,
    force: opts.force,
    silent: opts.silentAnnounce,
  });

  const children = buildBannerChildren(formatted, {
    retryLabel: opts.retryLabel,
    onRetry: opts.onRetry,
    compact: false,
  });
  slot.el.replaceChildren(
    ...children.filter(
      (c): c is Node =>
        c !== null &&
        c !== undefined &&
        typeof c === "object" &&
        "nodeType" in c,
    ),
  );

  return formatted;
}
