/**
 * Sanitização estrita para eventos AG-UI e dados externos (AU1a / AU2a).
 * - Redige tokens, chaves, caminhos pessoais e argumentos sensíveis.
 * - Trata conteúdo externo (título de PR, descrição, check, erro) como dado puro.
 */

const TOKEN_PATTERNS: readonly RegExp[] = [
  /gh[pousr]_[A-Za-z0-9_]{20,}/g,
  /github_pat_[A-Za-z0-9_]{20,}/g,
  /sk-[A-Za-z0-9_-]{20,}/g,
  /Bearer\s+[A-Za-z0-9._~+/=-]{12,}/gi,
];

const WINDOWS_USER_PATH = /[A-Za-z]:\\Users\\[^\\\s"'`]+/gi;
const POSIX_HOME_PATH = /\/home\/[^/\s"'`]+/g;

export function redactSensitiveText(input: string, maxLen = 512): string {
  if (!input) return "";
  let out = String(input);
  for (const re of TOKEN_PATTERNS) {
    out = out.replace(re, "[redigido]");
  }
  out = out.replace(WINDOWS_USER_PATH, "[caminho-local]");
  out = out.replace(POSIX_HOME_PATH, "[caminho-local]");
  // Neutralizar possíveis caracteres de controle ou injeção visual
  let clean = "";
  for (let i = 0; i < out.length; i++) {
    const c = out.charCodeAt(i);
    clean +=
      (c >= 0 && c <= 8) ||
      c === 11 ||
      c === 12 ||
      (c >= 14 && c <= 31) ||
      c === 127
        ? " "
        : out[i];
  }
  out = clean;
  if (out.length > maxLen) {
    out = `${out.slice(0, maxLen - 1)}…`;
  }
  return out;
}

/** Sanitiza resumo de argumentos de ferramenta (nunca envia payload bruto). */
export function sanitizeToolArgs(raw: string): string {
  return redactSensitiveText(raw, 180);
}

/** Neutraliza texto vindo de PRs externas para exibição segura como dado. */
export function sanitizeExternalText(raw: unknown, maxLen = 200): string {
  if (typeof raw !== "string") return "";
  return redactSensitiveText(raw.trim(), maxLen);
}
