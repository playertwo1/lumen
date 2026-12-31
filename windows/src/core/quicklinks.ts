// Modelo e helpers puros de Quicklinks para a paleta de comandos e o Hub.

export type QuicklinkKind = "url" | "folder" | "deeplink";

export interface Quicklink {
  id: string;
  name: string;
  target: string;
  kind: QuicklinkKind;
  alias?: string | null;
  icon?: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface SaveQuicklinkInput {
  id?: string | null;
  name: string;
  target: string;
  kind: QuicklinkKind;
  alias?: string | null;
  icon?: string | null;
}

export interface OpenQuicklinkResult {
  id: string;
  kind: QuicklinkKind;
  resolvedTarget: string;
}

export interface QuicklinkValidationResult {
  valid: boolean;
  field?: "name" | "target" | "alias";
  error?: string;
}

export const QUICKLINK_QUERY_TOKEN = "{query}";

export const DANGEROUS_DEEPLINK_SCHEMES: ReadonlySet<string> = new Set([
  "file",
  "ms-msdt",
  "search-ms",
  "javascript",
  "cmd",
  "powershell",
  "vbscript",
  "data",
  "blob",
  "about",
  "shell",
  "ms-officecmd",
]);

const MAX_NAME_LEN = 120;
const MAX_TARGET_LEN = 2048;
const MAX_ALIAS_LEN = 32;

function hasControlChars(value: string): boolean {
  for (let i = 0; i < value.length; i++) {
    const code = value.charCodeAt(i);
    if (code < 0x20 || code === 0x7f) return true;
  }
  return false;
}

export function hasQueryPlaceholder(target: string): boolean {
  return target.includes(QUICKLINK_QUERY_TOKEN);
}

/** Substitui `{query}` pelo termo codificado com `encodeURIComponent`. */
export function resolveQuicklinkTarget(target: string, query: string): string {
  if (!hasQueryPlaceholder(target)) return target;
  const encoded = encodeURIComponent(query.trim());
  return target.split(QUICKLINK_QUERY_TOKEN).join(encoded);
}

export function extractDeeplinkScheme(target: string): string | null {
  const colon = target.indexOf(":");
  if (colon <= 0) return null;
  const scheme = target.slice(0, colon);
  if (!/^[a-zA-Z][a-zA-Z0-9+.-]*$/.test(scheme)) return null;
  return scheme.toLowerCase();
}

function isValidFolderSyntax(path: string): boolean {
  if (!path || hasControlChars(path) || hasQueryPlaceholder(path)) return false;
  if (/[|&;`<>"\0]/.test(path)) return false;
  const isWindowsDrive = /^[a-zA-Z]:[\\/]/.test(path);
  const isUnc = /^\\\\[^\\]+\\[^\\]+/.test(path);
  return isWindowsDrive || isUnc;
}

export function validateQuicklinkDraft(draft: {
  name: string;
  target: string;
  kind: QuicklinkKind;
  alias?: string | null;
}): QuicklinkValidationResult {
  const name = draft.name.trim();
  if (!name) {
    return {
      valid: false,
      field: "name",
      error: "Informe um nome para o quicklink.",
    };
  }
  if (name.length > MAX_NAME_LEN) {
    return {
      valid: false,
      field: "name",
      error: `O nome pode ter no máximo ${MAX_NAME_LEN} caracteres.`,
    };
  }
  if (hasControlChars(name)) {
    return {
      valid: false,
      field: "name",
      error: "O nome contém caracteres inválidos.",
    };
  }

  const alias = (draft.alias ?? "").trim();
  if (alias.length > MAX_ALIAS_LEN) {
    return {
      valid: false,
      field: "alias",
      error: `O apelido pode ter no máximo ${MAX_ALIAS_LEN} caracteres.`,
    };
  }
  if (alias && (/\s/.test(alias) || hasControlChars(alias))) {
    return {
      valid: false,
      field: "alias",
      error: "O apelido não pode conter espaços.",
    };
  }

  const target = draft.target.trim();
  if (!target) {
    return {
      valid: false,
      field: "target",
      error: "Informe o destino do quicklink.",
    };
  }
  if (target.length > MAX_TARGET_LEN) {
    return {
      valid: false,
      field: "target",
      error: "O destino informado é longo demais.",
    };
  }
  if (hasControlChars(target)) {
    return {
      valid: false,
      field: "target",
      error: "O destino contém caracteres inválidos.",
    };
  }

  if (draft.kind === "url") {
    const lower = target.toLowerCase();
    if (!lower.startsWith("http://") && !lower.startsWith("https://")) {
      return {
        valid: false,
        field: "target",
        error: "URLs devem começar com http:// ou https://.",
      };
    }
    try {
      const sample = target.split(QUICKLINK_QUERY_TOKEN).join("lumen");
      const parsed = new URL(sample);
      if (
        (parsed.protocol !== "http:" && parsed.protocol !== "https:") ||
        !parsed.hostname
      ) {
        return {
          valid: false,
          field: "target",
          error: "Endereço URL inválido.",
        };
      }
    } catch {
      return {
        valid: false,
        field: "target",
        error: "Endereço URL inválido.",
      };
    }
  } else if (draft.kind === "folder") {
    if (!isValidFolderSyntax(target)) {
      return {
        valid: false,
        field: "target",
        error:
          "Informe um caminho completo de pasta do Windows (ex.: C:\\Projetos\\app).",
      };
    }
  } else if (draft.kind === "deeplink") {
    const scheme = extractDeeplinkScheme(target);
    if (!scheme) {
      return {
        valid: false,
        field: "target",
        error:
          "Informe um protocolo válido (ex.: obsidian://open?vault=Notas).",
      };
    }
    if (DANGEROUS_DEEPLINK_SCHEMES.has(scheme)) {
      return {
        valid: false,
        field: "target",
        error: `O protocolo '${scheme}:' foi bloqueado por segurança.`,
      };
    }
    if (scheme === "http" || scheme === "https") {
      return {
        valid: false,
        field: "target",
        error: "Use o tipo URL para endereços http:// ou https://.",
      };
    }
  }

  return { valid: true };
}

export function quicklinkHost(target: string, kind: QuicklinkKind): string {
  if (kind === "url") {
    try {
      const sample = target.split(QUICKLINK_QUERY_TOKEN).join("lumen");
      return new URL(sample).hostname;
    } catch {
      return target;
    }
  }
  if (kind === "deeplink") {
    const scheme = extractDeeplinkScheme(target);
    return scheme ? `${scheme}://` : target;
  }
  return target;
}

export function defaultQuicklinkIcon(kind: QuicklinkKind): string {
  switch (kind) {
    case "folder":
      return "folder";
    case "deeplink":
      return "link";
    default:
      return "globe";
  }
}

export function quicklinkKindLabel(kind: QuicklinkKind): string {
  switch (kind) {
    case "folder":
      return "Pasta";
    case "deeplink":
      return "Deeplink";
    default:
      return "URL";
  }
}

export function formatQuicklinkSubtitle(quicklink: Quicklink): string {
  if (quicklink.kind === "folder") {
    return `${quicklink.target} · Pasta`;
  }
  if (hasQueryPlaceholder(quicklink.target)) {
    const host = quicklinkHost(quicklink.target, quicklink.kind);
    return `${host} · {query}`;
  }
  return quicklink.target;
}
