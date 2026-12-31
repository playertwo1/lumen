// Guarda estática: todo comando Tauri literal chamado em windows/src/**/*.ts
// precisa estar registrado no generate_handler! de windows/src-tauri/src/lib.rs.

import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import ts from "typescript";

const WINDOWS_DIR = join(dirname(fileURLToPath(import.meta.url)), "..");
const SRC_DIR = join(WINDOWS_DIR, "src");
const LIB_RS = join(WINDOWS_DIR, "src-tauri", "src", "lib.rs");

const DIRECT_CALLS = new Set(["call", "callOrThrow", "ask", "askT", "invoke"]);
const PREFIXED_CALLS = new Map([
  ["flowCall", "flow_"],
  ["flowCallOrThrow", "flow_"],
  ["notesCall", "notes_"],
  ["notesCallOrThrow", "notes_"],
]);

function walkTs(dir) {
  const out = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) {
      out.push(...walkTs(full));
    } else if (entry.isFile() && entry.name.endsWith(".ts")) {
      out.push(full);
    }
  }
  return out;
}

function registeredCommands(libRsSource) {
  const marker = "tauri::generate_handler![";
  const start = libRsSource.indexOf(marker);
  assert.notEqual(
    start,
    -1,
    "Não encontrei tauri::generate_handler![ em windows/src-tauri/src/lib.rs",
  );
  const bodyStart = start + marker.length;
  let depth = 1;
  let end = -1;
  for (let i = bodyStart; i < libRsSource.length; i++) {
    const ch = libRsSource[i];
    if (ch === "[") depth++;
    else if (ch === "]") {
      depth--;
      if (depth === 0) {
        end = i;
        break;
      }
    }
  }
  assert.notEqual(
    end,
    -1,
    "Não encontrei o fechamento de tauri::generate_handler![",
  );
  const body = libRsSource
    .slice(bodyStart, end)
    .replace(/\/\/[^\n]*/g, "")
    .replace(/#\[[^\]]*\]/g, "");
  const set = new Set();
  for (const raw of body.split(",")) {
    const trimmed = raw.trim();
    if (!trimmed) continue;
    const parts = trimmed.split("::");
    const name = parts[parts.length - 1].trim();
    if (/^[a-zA-Z_][a-zA-Z0-9_]*$/.test(name)) {
      set.add(name);
    }
  }
  return set;
}

function extractCalledCommands(filePath) {
  const source = readFileSync(filePath, "utf8");
  const sf = ts.createSourceFile(
    filePath,
    source,
    ts.ScriptTarget.Latest,
    true,
    ts.ScriptKind.TS,
  );
  const rel = relative(WINDOWS_DIR, filePath).replaceAll("\\", "/");
  const hits = [];

  function visit(node) {
    if (ts.isCallExpression(node) && node.arguments.length >= 1) {
      const expr = node.expression;
      const first = node.arguments[0];
      if (
        ts.isIdentifier(expr) &&
        (ts.isStringLiteral(first) || ts.isNoSubstitutionTemplateLiteral(first))
      ) {
        const fn = expr.text;
        let cmd = null;
        if (DIRECT_CALLS.has(fn)) {
          cmd = first.text;
        } else if (PREFIXED_CALLS.has(fn)) {
          cmd = `${PREFIXED_CALLS.get(fn)}${first.text}`;
        }
        if (cmd !== null) {
          const { line } = sf.getLineAndCharacterOfPosition(node.getStart(sf));
          hits.push({ cmd, file: rel, line: line + 1 });
        }
      }
    }
    ts.forEachChild(node, visit);
  }

  visit(sf);
  return hits;
}

test("todos os comandos Tauri chamados em windows/src estão registrados em lib.rs", () => {
  const registered = registeredCommands(readFileSync(LIB_RS, "utf8"));
  assert.ok(
    registered.size > 100,
    `Esperava >100 comandos em lib.rs, achei ${registered.size}`,
  );

  const byCmd = new Map();
  for (const file of walkTs(SRC_DIR)) {
    for (const hit of extractCalledCommands(file)) {
      const list = byCmd.get(hit.cmd) ?? [];
      list.push(`${hit.file}:${hit.line}`);
      byCmd.set(hit.cmd, list);
    }
  }

  const missing = [...byCmd.entries()]
    .filter(([cmd]) => !registered.has(cmd))
    .sort(([a], [b]) => a.localeCompare(b));

  assert.equal(
    missing.length,
    0,
    `Comandos Tauri sem registro em generate_handler! (${missing.length}):\n${missing
      .map(([cmd, locs]) => `  - ${cmd} (${locs.join(", ")})`)
      .join("\n")}`,
  );
});
