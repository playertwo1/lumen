// Confere THIRD-PARTY-LICENSES.txt (gerado por scripts/licencas.mjs) sem rodar o
// cargo: cada pacote npm de produção do lock está no arquivo com a versão certa; cada
// Rust listado existe no Cargo.lock; cada dependência direta dos executáveis está na
// lista; cada item do índice de licencas-extra está no arquivo, e a versão de
// sherpa-onnx-sys é a do Cargo.lock; e o texto não tem caminho de usuário.

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const WINDOWS = join(dirname(fileURLToPath(import.meta.url)), "..");
const RAIZ = join(WINDOWS, "..");
const ler = (arquivo) => readFileSync(join(RAIZ, arquivo), "utf8");

const texto = ler("THIRD-PARTY-LICENSES.txt");

// Cada pacote listado: "- nome versão (Rust|npm|nativa), licença: …".
const listados = new Map();
for (const m of texto.matchAll(/^- (\S+) (\S+) \((Rust|npm|nativa)\)/gm)) {
  listados.set(`${m[3]}|${m[1]}|${m[2]}`, true);
}
const EXTRA = join(WINDOWS, "scripts", "licencas-extra");
const indice = JSON.parse(readFileSync(join(EXTRA, "indice.json"), "utf8"));
const listadoNpm = (nome, versao) => listados.has(`npm|${nome}|${versao}`);
const nomesRust = new Set(
  [...listados.keys()]
    .filter((k) => k.startsWith("Rust|"))
    .map((k) => k.split("|")[1]),
);

// Pares nome/versão de todo [[package]] de um Cargo.lock.
function pacotesDoCargoLock() {
  const pares = new Set();
  for (const bloco of ler("windows/Cargo.lock").split(/^\[\[package\]\]$/m)) {
    const nome = bloco.match(/^name = "(.+)"$/m)?.[1];
    const versao = bloco.match(/^version = "(.+)"$/m)?.[1];
    if (nome && versao) pares.add(`${nome}|${versao}`);
  }
  return pares;
}

// Nomes das dependências normais (e de cfg(windows)) de um Cargo.toml, sem cargo.
// Lê [dependencies], [target.'cfg(windows)'.dependencies] e a forma de tabela
// [dependencies.nome]. Renomeadas com `package = "…"` contam pelo nome real.
function dependenciasDiretas(caminho) {
  const nomes = new Set();
  let secao = false;
  for (const linha of ler(caminho).split("\n")) {
    const t = linha.trim();
    const cab = t.match(/^\[(.+)\]$/);
    if (cab) {
      const s = cab[1];
      const alvo = s.match(
        /^(?:target\.(?:'([^']*)'|"([^"]*)")\.)?dependencies(?:\.(.+))?$/,
      );
      const cfgOk = !s.startsWith("target.") || /cfg\(windows\)/.test(s);
      if (alvo && cfgOk && alvo[3]) {
        nomes.add(alvo[3].replace(/"/g, ""));
        secao = false;
      } else {
        secao = Boolean(alvo && cfgOk);
      }
      continue;
    }
    if (!secao) continue;
    const dep = t.match(/^([A-Za-z0-9_-]+)\s*=/);
    if (!dep) continue;
    const real = t.match(/\bpackage\s*=\s*"([^"]+)"/);
    nomes.add(real ? real[1] : dep[1]);
  }
  return nomes;
}

test("npm: cada pacote de produção do lock está na lista com a versão certa", () => {
  const lock = JSON.parse(ler("windows/package-lock.json"));
  const faltando = [];
  let conferidos = 0;
  for (const [chave, info] of Object.entries(lock.packages)) {
    const i = chave.lastIndexOf("node_modules/");
    if (i < 0 || info.dev || info.devOptional) continue;
    conferidos++;
    const nome = chave.slice(i + "node_modules/".length);
    if (!listadoNpm(nome, info.version))
      faltando.push(`${nome} ${info.version}`);
  }
  assert.ok(conferidos > 0, "o lock não tem dependências de produção");
  assert.deepEqual(faltando, []);
});

test("Rust: cada nome e versão listado existe no Cargo.lock", () => {
  const lock = pacotesDoCargoLock();
  const fora = [...listados.keys()]
    .filter((k) => k.startsWith("Rust|"))
    .map((k) => k.slice("Rust|".length))
    .filter((par) => !lock.has(par));
  assert.ok(nomesRust.size > 0, "nenhum pacote Rust listado");
  assert.deepEqual(fora, []);
});

test("vendor: a cópia alterada do sherpa-onnx-sys está no [patch], na lista com a licença dela, e sem espeak-ng, ucd nem piper", () => {
  assert.match(
    ler("windows/Cargo.toml"),
    /\[patch\.crates-io\]\s*\nsherpa-onnx-sys = \{ path = "vendor\/sherpa-onnx-sys" \}/,
  );
  assert.ok(
    listados.has("Rust|sherpa-onnx-sys|1.13.8"),
    "sherpa-onnx-sys não está na lista",
  );
  const licenca = readFileSync(
    join(WINDOWS, "vendor", "sherpa-onnx-sys", "LICENSE"),
    "utf8",
  )
    .replace(/\r\n?/g, "\n")
    .trim();
  assert.ok(texto.includes(licenca), "a licença da cópia não está no arquivo");
  const tts = [...listados.keys()].filter((k) =>
    /^nativa\|(espeak-ng|ucd|piper-phonemize)\|/.test(k),
  );
  assert.deepEqual(tts, []);
});

test("licencas-extra: cada item do índice está na lista com o texto, e o sherpa-onnx-sys é o do Cargo.lock", () => {
  const lock = pacotesDoCargoLock();
  const faltando = [];
  if (!lock.has(`sherpa-onnx-sys|${indice["sherpa-onnx-sys"]}`)) {
    faltando.push(
      `sherpa-onnx-sys ${indice["sherpa-onnx-sys"]} não está no Cargo.lock: revise as bibliotecas nativas`,
    );
  }
  for (const item of indice.itens) {
    const chave = `${item.origem}|${item.nome}|${item.versao}`;
    if (!listados.has(chave)) faltando.push(`${chave} não está na lista`);
    if (item.origem === "Rust" && !lock.has(`${item.nome}|${item.versao}`)) {
      faltando.push(`${chave} não está no Cargo.lock`);
    }
    const conteudo = readFileSync(join(EXTRA, item.arquivo), "utf8")
      .replace(/^\uFEFF/, "")
      .replace(/\r\n?/g, "\n")
      .trim();
    if (!texto.includes(conteudo)) {
      faltando.push(`o texto de ${chave} não está no arquivo`);
    }
  }
  assert.ok(indice.itens.length > 0, "o índice está vazio");
  assert.deepEqual(faltando, []);
});

test("Rust: toda dependência direta do app e dos executáveis está na lista", () => {
  const diretas = [
    "windows/src-tauri/Cargo.toml",
    "windows/hook/Cargo.toml",
    "windows/firefox-host/Cargo.toml",
  ].flatMap((c) => [...dependenciasDiretas(c)]);
  assert.ok(diretas.length > 0, "nenhuma dependência direta lida");
  const faltando = [...new Set(diretas)].filter((n) => !nomesRust.has(n));
  assert.deepEqual(faltando, []);
});

test("texto: sem caminho de usuário do Windows, Linux ou macOS", () => {
  const padroes = [
    /\b[A-Za-z]:\\/,
    /\b[A-Za-z]:\/(?!\/)/,
    /\/Users\//,
    /\/home\//,
    /\.cargo[\\/]/,
    /\bAppData\b/i,
  ];
  // Só as linhas, nunca o conteúdo, para não copiar nada para o log do CI.
  const achados = [];
  texto.split("\n").forEach((linha, i) => {
    if (padroes.some((p) => p.test(linha))) achados.push(i + 1);
  });
  assert.deepEqual(achados, []);
});

test("arquivo: UTF-8 com LF, sem BOM e com a linha final", () => {
  assert.ok(!texto.includes("\r"), "há CR no arquivo");
  assert.ok(!texto.startsWith("\uFEFF"), "há BOM no início");
  assert.ok(texto.endsWith("\n"), "falta a linha final");
});
