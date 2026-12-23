// Gera THIRD-PARTY-LICENSES.txt, na raiz do repositório: nome, versão, licença e
// texto das dependências que vão dentro do instalador do Windows.
//
//   npm run licencas        (em windows/)
//
// Rust: as dependências normais alcançadas pelo app e pelos executáveis embutidos
// (coucou-hook, lumen-firefox-host), pelo `cargo metadata --offline --locked` (não
// compila). Fora: o que é só dev ou build, e os crates do próprio repositório. O
// crate copiado em windows/vendor/ (sherpa-onnx-sys, alterado) é de terceiro e entra.
// npm: as dependências de produção de windows/package-lock.json, com o texto lido de
// windows/node_modules. Nativas: as bibliotecas C/C++ que sherpa-onnx-sys liga
// estaticamente, e os pacotes Rust sem arquivo de licença, ambos descritos e com texto
// em scripts/licencas-extra/ (índice indice.json). Não usa rede nem pacote novo. A saída
// não tem data nem caminho local, e textos iguais aparecem uma vez só, com os pacotes
// que os usam.

import { execFileSync } from "node:child_process";
import {
  existsSync,
  readdirSync,
  readFileSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { dirname, join, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";

const WINDOWS = join(dirname(fileURLToPath(import.meta.url)), "..");
const SAIDA = join(WINDOWS, "..", "THIRD-PARTY-LICENSES.txt");
const EXTRA = join(WINDOWS, "scripts", "licencas-extra");
// Cópias de terceiros alteradas, sem `source` no cargo metadata (caminho local).
const VENDOR = resolve(WINDOWS, "vendor").toLowerCase() + sep;
const dentroDeVendor = (pasta) =>
  (resolve(pasta).toLowerCase() + sep).startsWith(VENDOR);
const RAIZES_RUST = ["coucou", "coucou-hook", "lumen-firefox-host"];
const ALVO = "x86_64-pc-windows-msvc";
const ARQUIVO_LICENCA = /^(LICEN[CS]E|UNLICEN[CS]E|COPYING|NOTICE)/i;
// Licenças a relatar (não a remover): copyleft forte, fraco ou de arquivo, e sem licença.
const RELATAR = /GPL|MPL|UNLICENSED/i;
const SEPARADOR = "=".repeat(72);

function lerTexto(arquivo) {
  return readFileSync(arquivo, "utf8")
    .replace(/^\uFEFF/, "")
    .replace(/\r\n?/g, "\n")
    .trim();
}

// Todos os LICENSE*, COPYING* e NOTICE* da pasta, em ordem de nome, e os arquivos
// de uma pasta LICENSES/ (convenção REUSE, usada por alguns crates).
function textoDaPasta(pasta) {
  if (!existsSync(pasta)) return "";
  const arquivos = readdirSync(pasta)
    .filter((n) => ARQUIVO_LICENCA.test(n))
    .map((n) => join(pasta, n));
  const reuse = join(pasta, "LICENSES");
  if (existsSync(reuse) && statSync(reuse).isDirectory()) {
    arquivos.push(...readdirSync(reuse).map((n) => join(reuse, n)));
  }
  return arquivos
    .filter((f) => statSync(f).isFile())
    .sort()
    .map((f) => lerTexto(f))
    .filter(Boolean)
    .join("\n\n");
}

function coletarRust() {
  const saida = execFileSync(
    "cargo",
    [
      "metadata",
      "--format-version",
      "1",
      "--locked",
      "--offline",
      "--filter-platform",
      ALVO,
    ],
    {
      cwd: WINDOWS,
      encoding: "utf8",
      maxBuffer: 1 << 28,
      stdio: ["ignore", "pipe", "pipe"],
    },
  );
  const meta = JSON.parse(saida);
  const porId = new Map(meta.packages.map((p) => [p.id, p]));
  const nos = new Map(meta.resolve.nodes.map((n) => [n.id, n]));

  const raizes = RAIZES_RUST.map((nome) => {
    const p = meta.packages.find((q) => !q.source && q.name === nome);
    if (!p) throw new Error(`${nome} não está no workspace de windows/`);
    return p.id;
  });

  // Busca em largura por dependências normais; quem trouxe cada pacote fica
  // guardado, para o relatório mostrar um caminho até ele.
  const quem = new Map(raizes.map((id) => [id, null]));
  const fila = [...raizes];
  for (let i = 0; i < fila.length; i++) {
    for (const dep of nos.get(fila[i]).deps) {
      if (quem.has(dep.pkg)) continue;
      if (!dep.dep_kinds.some((k) => k.kind === null)) continue;
      quem.set(dep.pkg, fila[i]);
      fila.push(dep.pkg);
    }
  }

  const cadeia = (id) => {
    const nomes = [];
    for (let atual = id; atual; atual = quem.get(atual)) {
      nomes.unshift(porId.get(atual).name);
    }
    return nomes.join(" → ");
  };

  const registros = [];
  for (const id of quem.keys()) {
    const p = porId.get(id);
    // Crate do próprio repositório: sem source e fora de vendor/.
    if (!p.source && !dentroDeVendor(dirname(p.manifest_path))) continue;
    registros.push({
      origem: "Rust",
      nome: p.name,
      versao: p.version,
      licenca: p.license ?? "",
      texto: textoDaPasta(dirname(p.manifest_path)),
      caminho: cadeia(id),
    });
  }
  return registros;
}

function coletarNpm() {
  const lock = JSON.parse(
    readFileSync(join(WINDOWS, "package-lock.json"), "utf8"),
  );
  const manifesto = JSON.parse(
    readFileSync(join(WINDOWS, "package.json"), "utf8"),
  );
  const direto = new Set(Object.keys(manifesto.dependencies ?? {}));
  const registros = [];
  for (const [chave, info] of Object.entries(lock.packages)) {
    const i = chave.lastIndexOf("node_modules/");
    if (i < 0 || info.dev || info.devOptional) continue;
    const nome = chave.slice(i + "node_modules/".length);
    const pasta = join(WINDOWS, chave);
    if (!existsSync(pasta)) {
      throw new Error(`${nome} não está instalado: rode npm ci em windows/`);
    }
    const pacote = JSON.parse(
      readFileSync(join(pasta, "package.json"), "utf8"),
    );
    const licenca = textoLicenca(info.license) || textoLicenca(pacote.license);
    registros.push({
      origem: "npm",
      nome,
      versao: info.version,
      licenca,
      texto: textoDaPasta(pasta),
      caminho: direto.has(nome)
        ? "dependência direta (windows/package.json)"
        : "dependência transitiva (windows/package-lock.json)",
    });
  }
  return registros;
}

function textoLicenca(valor) {
  if (typeof valor === "string") return valor.trim();
  if (valor && typeof valor.type === "string") return valor.type.trim();
  return "";
}

const chaveOrdem = (r) => `${r.origem} ${r.nome} ${r.versao}`;
const linhaPacote = (r) =>
  `- ${r.nome} ${r.versao} (${r.origem}), licença: ${r.licenca || "não declarada"}`;

function montarArquivo(registros) {
  const grupos = new Map();
  const semTexto = [];
  for (const r of registros) {
    if (!r.texto) {
      semTexto.push(r);
      continue;
    }
    if (!grupos.has(r.texto)) grupos.set(r.texto, []);
    grupos.get(r.texto).push(r);
  }
  const blocos = [...grupos.entries()];
  const contar = (origem) =>
    registros.filter((r) => r.origem === origem).length;

  const linhas = [
    "Licenças de terceiros do Lumen",
    "",
    "Este arquivo vai com o instalador do Lumen para Windows. Lista cada biblioteca que o programa usa, com nome, versão, licença declarada e o texto da licença quando o próprio pacote o traz. Trechos de código copiados de outros projetos estão em THIRD-PARTY-NOTICES.md.",
    "",
    "Gerado por windows/scripts/licencas.mjs (npm run licencas, em windows/). Não editar à mão.",
    "",
    `Pacotes: ${contar("Rust")} Rust, ${contar("npm")} npm e ${contar("nativa")} bibliotecas nativas. Textos de licença diferentes: ${blocos.length}.`,
  ];
  blocos.forEach(([texto, membros], i) => {
    linhas.push(
      "",
      SEPARADOR,
      `Texto ${i + 1}, usado por ${membros.length} pacote(s):`,
      "",
      ...membros.map(linhaPacote),
      "",
      texto,
    );
  });
  if (semTexto.length > 0) {
    linhas.push("", SEPARADOR, "Pacotes sem arquivo de licença", "");
    for (const r of semTexto) {
      linhas.push(
        `- ${r.nome} ${r.versao} (${r.origem}), licença: ${r.licenca || "não declarada"}, texto não incluído pelo pacote`,
      );
    }
  }
  return `${linhas.join("\n")}\n`;
}

function relatar(registros) {
  const porLicenca = new Map();
  for (const r of registros) {
    const chave = r.licenca || "(vazia)";
    porLicenca.set(chave, (porLicenca.get(chave) ?? 0) + 1);
  }
  console.log("Contagem por licença:");
  for (const [licenca, n] of [...porLicenca.entries()].sort(([a], [b]) =>
    a < b ? -1 : a > b ? 1 : 0,
  )) {
    console.log(`  ${n}  ${licenca}`);
  }
  const revisar = registros.filter(
    (r) =>
      !r.licenca ||
      /^(UNKNOWN|NOASSERTION)$/i.test(r.licenca) ||
      RELATAR.test(r.licenca),
  );
  console.log(`Para revisar: ${revisar.length} (nada foi removido)`);
  for (const r of revisar) {
    console.log(
      `  ${r.nome} ${r.versao} (${r.origem}): licença "${r.licenca || "(vazia)"}", caminho: ${r.caminho}`,
    );
  }
  const semTexto = registros.filter((r) => !r.texto);
  console.log(`Sem arquivo de licença no pacote: ${semTexto.length}`);
}

// Bibliotecas nativas do índice (que o cargo não lista) e textos de pacotes Rust sem
// arquivo de licença. Falha se a versão do sherpa-onnx-sys no Cargo.lock mudou: aí o
// índice precisa ser revisto antes de o arquivo sair.
function aplicarExtra(registros) {
  const indice = JSON.parse(readFileSync(join(EXTRA, "indice.json"), "utf8"));
  const sys = registros.find(
    (r) => r.origem === "Rust" && r.nome === "sherpa-onnx-sys",
  );
  if (!sys || sys.versao !== indice["sherpa-onnx-sys"]) {
    throw new Error(
      `sherpa-onnx-sys ${sys?.versao ?? "ausente"} não bate com scripts/licencas-extra/indice.json (${indice["sherpa-onnx-sys"]}): revise as bibliotecas nativas`,
    );
  }
  for (const item of indice.itens) {
    const texto = lerTexto(join(EXTRA, item.arquivo));
    if (item.origem === "nativa") {
      registros.push({
        origem: "nativa",
        nome: item.nome,
        versao: item.versao,
        licenca: item.licenca,
        texto,
        caminho: `ligada por sherpa-onnx-sys (build.rs): ${item.bibliotecas.join(", ")}`,
      });
      continue;
    }
    const r = registros.find(
      (x) =>
        x.origem === "Rust" && x.nome === item.nome && x.versao === item.versao,
    );
    if (!r) {
      throw new Error(
        `${item.nome} ${item.versao} não está no grafo do app: revise o índice`,
      );
    }
    if (!r.texto) r.texto = texto;
  }
  return registros;
}

function principal() {
  const registros = aplicarExtra([...coletarRust(), ...coletarNpm()]).sort(
    (a, b) => {
      const x = chaveOrdem(a);
      const y = chaveOrdem(b);
      return x < y ? -1 : x > y ? 1 : 0;
    },
  );
  writeFileSync(SAIDA, montarArquivo(registros), "utf8");
  console.log(`Gravado: ${registros.length} pacotes.`);
  relatar(registros);
}

principal();
