/**
 * Parser e utilitários de wikilinks inline (`[[Nota]]` e `[[Nota|Apelido]]`)
 * para o Anotador. Espelha o parser Rust em `windows/src-tauri/src/notes/wikilinks.rs`:
 * ignora blocos de código cercados (``` / ~~~), trechos inline (`...`),
 * embeds `![[...]]` e âncoras de título `[[Nota#Seção]]`.
 */

export type WikilinkSegment =
  | { kind: "text"; text: string }
  | { kind: "wikilink"; raw: string; target: string; alias: string | null };

export interface WikilinkTrigger {
  /** Índice do `[[` no texto do textarea. */
  start: number;
  /** Posição atual do cursor (fim do trecho da query). */
  end: number;
  /** Texto digitado após `[[` até o cursor. */
  query: string;
}

export interface CaretCoords {
  top: number;
  left: number;
  lineHeight: number;
}

export function normalizeWikilinkKey(text: string): string {
  return text
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .trim()
    .replace(/\s+/g, " ");
}

function detectOpeningFence(
  text: string,
  lineStart: number,
): { ch: string; len: number } | null {
  const n = text.length;
  let idx = lineStart;
  let spaces = 0;
  while (idx < n && text[idx] === " " && spaces < 3) {
    idx++;
    spaces++;
  }
  if (idx >= n) return null;
  const ch = text[idx];
  if (ch !== "`" && ch !== "~") return null;
  const start = idx;
  while (idx < n && text[idx] === ch) idx++;
  const len = idx - start;
  if (len < 3) return null;
  if (ch === "`") {
    let scan = idx;
    while (scan < n && text[scan] !== "\n") {
      if (text[scan] === "`") return null;
      scan++;
    }
  }
  return { ch, len };
}

function isClosingFence(
  text: string,
  lineStart: number,
  fenceCh: string,
  minLen: number,
): boolean {
  const n = text.length;
  let idx = lineStart;
  let spaces = 0;
  while (idx < n && text[idx] === " " && spaces < 3) {
    idx++;
    spaces++;
  }
  const start = idx;
  while (idx < n && text[idx] === fenceCh) idx++;
  if (idx - start < minLen) return false;
  while (idx < n && text[idx] !== "\n") {
    const c = text[idx];
    if (c !== " " && c !== "\t" && c !== "\r") return false;
    idx++;
  }
  return true;
}

function advanceToNextLine(text: string, start: number): number {
  const nl = text.indexOf("\n", start);
  return nl === -1 ? text.length : nl + 1;
}

function findClosingBackticks(
  text: string,
  start: number,
  ticks: number,
): number | null {
  const n = text.length;
  let i = start;
  while (i < n) {
    if (text[i] === "\n") return null;
    if (text[i] === "`") {
      const runStart = i;
      while (i < n && text[i] === "`") i++;
      if (i - runStart === ticks) return i;
      continue;
    }
    i++;
  }
  return null;
}

function parseWikilinkAt(
  text: string,
  start: number,
): { end: number; target: string; alias: string | null } | null {
  const n = text.length;
  let i = start + 2;
  while (i + 1 < n) {
    const ch = text[i];
    if (ch === "\n" || ch === "\r" || ch === "[") return null;
    if (ch === "]") {
      if (text[i + 1] === "]") {
        const inner = text.slice(start + 2, i);
        const pipeIdx = inner.indexOf("|");
        const rawTarget = pipeIdx === -1 ? inner : inner.slice(0, pipeIdx);
        const rawAlias = pipeIdx === -1 ? null : inner.slice(pipeIdx + 1);
        const target = rawTarget.trim();
        if (!target || target.includes("#")) return null;
        const alias = rawAlias?.trim() ? rawAlias.trim() : null;
        return { end: i + 2, target, alias };
      }
      return null;
    }
    i++;
  }
  return null;
}

/**
 * Divide `text` em segmentos de texto simples e wikilinks clicáveis,
 * preservando código cercado e inline sem alterar o conteúdo.
 */
export function parseWikilinkSegments(text: string): WikilinkSegment[] {
  if (!text) return [];
  const n = text.length;
  const segments: WikilinkSegment[] = [];
  let textStart = 0;
  let i = 0;
  let atLineStart = true;
  let fence: { ch: string; len: number } | null = null;

  const pushText = (end: number) => {
    if (end > textStart) {
      segments.push({ kind: "text", text: text.slice(textStart, end) });
    }
  };

  while (i < n) {
    if (atLineStart) {
      if (fence) {
        if (isClosingFence(text, i, fence.ch, fence.len)) {
          fence = null;
        }
        i = advanceToNextLine(text, i);
        atLineStart = true;
        continue;
      }
      const opened = detectOpeningFence(text, i);
      if (opened) {
        fence = opened;
        i = advanceToNextLine(text, i);
        atLineStart = true;
        continue;
      }
    }

    const ch = text[i];
    if (ch === "\n") {
      atLineStart = true;
      i++;
      continue;
    }
    atLineStart = false;

    if (ch === "`") {
      const runStart = i;
      while (i < n && text[i] === "`") i++;
      const ticks = i - runStart;
      const closeEnd = findClosingBackticks(text, i, ticks);
      if (closeEnd !== null) {
        i = closeEnd;
      }
      continue;
    }

    if (ch === "[" && i + 1 < n && text[i + 1] === "[") {
      const isEmbed = i > 0 && text[i - 1] === "!";
      if (!isEmbed) {
        const parsed = parseWikilinkAt(text, i);
        if (parsed) {
          pushText(i);
          segments.push({
            kind: "wikilink",
            raw: text.slice(i, parsed.end),
            target: parsed.target,
            alias: parsed.alias,
          });
          i = parsed.end;
          textStart = i;
          continue;
        }
      }
      i += 2;
      continue;
    }

    i++;
  }

  pushText(n);
  return segments;
}

/**
 * Detecta se a posição `caret` está dentro de um gatilho `[[query` aberto
 * (fora de blocos de código, spans inline e embeds `![[`).
 */
export function detectWikilinkTrigger(
  text: string,
  caret: number,
): WikilinkTrigger | null {
  const pos = Math.max(0, Math.min(caret, text.length));
  if (pos < 2) return null;

  // Verifica se estamos dentro de bloco de código cercado ou span inline.
  let i = 0;
  let atLineStart = true;
  let fence: { ch: string; len: number } | null = null;
  let activeInlineTicks: number | null = null;

  while (i < pos) {
    if (atLineStart) {
      if (fence) {
        if (isClosingFence(text, i, fence.ch, fence.len)) {
          fence = null;
        }
        const nextLine = advanceToNextLine(text, i);
        if (nextLine > pos) return null;
        i = nextLine;
        atLineStart = true;
        continue;
      }
      const opened = detectOpeningFence(text, i);
      if (opened) {
        fence = opened;
        const nextLine = advanceToNextLine(text, i);
        if (nextLine > pos) return null;
        i = nextLine;
        atLineStart = true;
        continue;
      }
    }

    const ch = text[i];
    if (ch === "\n") {
      atLineStart = true;
      activeInlineTicks = null;
      i++;
      continue;
    }
    atLineStart = false;

    if (ch === "`") {
      const runStart = i;
      while (i < pos && text[i] === "`") i++;
      const ticks = i - runStart;
      if (activeInlineTicks === null) {
        activeInlineTicks = ticks;
      } else if (activeInlineTicks === ticks) {
        activeInlineTicks = null;
      }
      continue;
    }
    i++;
  }

  if (fence !== null || activeInlineTicks !== null) return null;

  // Procura `[[` na linha atual antes do cursor.
  const lineStart = text.lastIndexOf("\n", pos - 1) + 1;
  const lineBefore = text.slice(lineStart, pos);
  const openRel = lineBefore.lastIndexOf("[[");
  if (openRel === -1) return null;

  const start = lineStart + openRel;
  if (start > 0 && text[start - 1] === "!") return null;

  const query = text.slice(start + 2, pos);
  if (
    query.includes("]") ||
    query.includes("[") ||
    query.includes("\n") ||
    query.includes("\r") ||
    query.includes("|") ||
    query.includes("#")
  ) {
    return null;
  }

  return { start, end: pos, query };
}

/**
 * Substitui o trecho `[[query` (e eventual `]]` imediato) por `[[title]]`.
 */
export function applyWikilinkCompletion(
  text: string,
  trigger: WikilinkTrigger,
  title: string,
): { value: string; caret: number } {
  const cleanTitle = title.trim();
  let replaceEnd = trigger.end;
  if (text.slice(replaceEnd, replaceEnd + 2) === "]]") {
    replaceEnd += 2;
  }
  const inserted = `[[${cleanTitle}]]`;
  const value =
    text.slice(0, trigger.start) + inserted + text.slice(replaceEnd);
  return {
    value,
    caret: trigger.start + inserted.length,
  };
}

/**
 * Mede a posição aproximada (top, left) do cursor dentro de um `<textarea>`
 * usando um espelho oculto. Em ambientes sem layout (testes Node/FakeDOM),
 * retorna coordenadas padrão seguras.
 */
export function measureTextareaCaret(
  textarea: HTMLTextAreaElement,
  position: number,
): CaretCoords {
  const fallback: CaretCoords = { top: 28, left: 0, lineHeight: 22 };
  if (
    typeof document === "undefined" ||
    typeof window === "undefined" ||
    typeof window.getComputedStyle !== "function"
  ) {
    return fallback;
  }
  try {
    const style = window.getComputedStyle(textarea);
    const mirror = document.createElement("div");
    const copyProps = [
      "boxSizing",
      "width",
      "fontFamily",
      "fontSize",
      "fontWeight",
      "fontStyle",
      "letterSpacing",
      "lineHeight",
      "textTransform",
      "textIndent",
      "paddingTop",
      "paddingRight",
      "paddingBottom",
      "paddingLeft",
      "borderTopWidth",
      "borderRightWidth",
      "borderBottomWidth",
      "borderLeftWidth",
      "wordSpacing",
      "tabSize",
    ] as const;

    mirror.style.position = "absolute";
    mirror.style.visibility = "hidden";
    mirror.style.pointerEvents = "none";
    mirror.style.whiteSpace = "pre-wrap";
    mirror.style.wordWrap = "break-word";
    mirror.style.overflow = "hidden";
    mirror.style.top = "0";
    mirror.style.left = "-9999px";

    for (const prop of copyProps) {
      mirror.style[prop] = style[prop];
    }

    const textBefore = textarea.value.slice(0, position);
    mirror.textContent = textBefore;
    const marker = document.createElement("span");
    marker.textContent = "\u200b";
    mirror.appendChild(marker);
    document.body.appendChild(mirror);

    const parsedLineHeight = Number.parseFloat(style.lineHeight);
    const fontSize = Number.parseFloat(style.fontSize) || 14;
    const lineHeight = Number.isFinite(parsedLineHeight)
      ? parsedLineHeight
      : Math.round(fontSize * 1.55);

    const top = marker.offsetTop - (textarea.scrollTop || 0) + lineHeight + 4;
    const left = Math.max(0, marker.offsetLeft - (textarea.scrollLeft || 0));

    document.body.removeChild(mirror);
    return { top, left, lineHeight };
  } catch {
    return fallback;
  }
}
