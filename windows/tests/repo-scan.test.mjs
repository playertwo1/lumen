// J17.0a / M10.2: varredura do repositório versionado atrás de dados reais.
// Procura tokens com cara real, telefones brasileiros completos, e-mails fora de
// domínios de exemplo e caminhos pessoais do Windows em fixtures, testes e docs.
// Se achar algo, o teste mostra SÓ arquivo e linha (nunca o conteúdo), para não
// copiar o dado para o log do CI.

import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const raiz = join(dirname(fileURLToPath(import.meta.url)), "..", "..");

// Só o que o fork mantém: windows/, android/relay/ e docs/ em texto.
// Ficam de fora o código do upstream (Android do Coucou e design) e as páginas
// legais em HTML, que trazem o contato do autor do projeto original, público de
// propósito.
const DENTRO = [
  /^windows\//,
  /^android\/relay\//,
  /^docs\/.*\.(md|json)$/,
  /^[^/]+\.md$/,
];
const FORA = [/\.lock$/, /package-lock\.json$/];
const EXT_TEXTO =
  /\.(rs|ts|tsx|mjs|js|json|md|html|toml|yml|yaml|txt|ps1|sh|css)$/i;
const ESTE_ARQUIVO = "windows/tests/repo-scan.test.mjs";

// Tokens: padrões montados por partes para este arquivo não se achar sozinho.
const TOKENS = [
  ["sk-", /\bsk-[A-Za-z0-9_-]{20,}/],
  ["ghp_", /\bgh[pousr]_[A-Za-z0-9]{30,}/],
  ["github_pat_", /\bgithub_pat_[A-Za-z0-9_]{30,}/],
  ["xox", /\bxox[abprs]-[A-Za-z0-9-]{10,}/],
  ["AKIA", /\bAKIA[0-9A-Z]{16}\b/],
  ["PEM", new RegExp("-----BEGIN (?:[A-Z]+ )?PRIVATE " + "KEY-----")],
  ["Bearer", /\bBearer\s+[A-Za-z0-9._~+/=-]{24,}/],
];
// Fixtures de redação precisam de "tokens" falsos; um token com uma destas marcas
// é sintético por construção (nenhum token real as traz).
const MARCA_FALSA =
  /(sintetic|secret|fake|falso|nope|exemplo|example|dummy|sig1234|1234567890|abcdef|xxxx|0000)/i;

// Telefone brasileiro completo (DDD + 9 + 8 dígitos), com ou sem +55 e separadores.
const TELEFONE =
  /(?:\+?55[\s.-]?)?\(?\b[1-9][1-9]\)?[\s.-]?9\d{4}[\s.-]?\d{4}\b/g;
const TELEFONE_55 = /\b55[1-9][1-9]9?\d{8}\b/g;
// Número óbvio de exemplo: restante todo igual, "9000-0000" ou "91234-5678".
function telefoneDeExemplo(bruto) {
  const d = bruto.replace(/\D/g, "");
  const resto = d.slice(-9);
  return (
    /^(\d)\1+$/.test(resto.slice(1)) ||
    resto.startsWith("9000") ||
    resto === "912345678"
  );
}

const EMAIL = /[A-Za-z0-9._%+-]+@([A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)+)/g;
const CAMINHO = /[A-Za-z]:[\\/]+Users[\\/]+([^\\/\s"'`<>|*?:]+)/g;

// E-mail só passa se o domínio for de exemplo/serviço ou se não for e-mail de verdade
// (JID do WhatsApp, "2x.png", "0.5", "ci.yml"); o resto, caso a caso em EXCECOES.
const DOMINIO_OK = new RegExp(
  "(^|\\.)(example(\\.(com|org|net))?|exemplo(\\.[a-z]+)?|teste(\\.[a-z]+)?|test|invalid|localhost|" +
    "anthropic\\.com|github\\.com|noreply\\.github\\.com|" +
    // JIDs do WhatsApp (numero@s.whatsapp.net, @g.us, @c.us) e host de fixture do Spotify
    "s\\.whatsapp\\.net|g\\.us|c\\.us|i\\.scdn\\.co)$",
  "i",
);
const LOCAL_OK = /^(noreply|no-reply|teste|test|exemplo|example)/i;
// Domínios inventados de fixtures (clientes/lojas fictícios): rótulos genéricos.
const DOMINIO_FICTICIO =
  /^(?:[a-z]|[a-z]{1,2}\.[a-z]|client|cliente|clients|kunde|klien|musteri|notclient|mail\.client|company|franchise|clara|archi|shop|pro|dominio|yourdomain|outro|evil)\.[a-z]{1,4}$/i;
// Não é e-mail: terminação numérica ("top@0.5", "pw@127.0.0.1") ou nome de arquivo.
const NAO_EMAIL =
  /(\.\d+$|^\d+\.[a-z]{2,4}$|\.(png|jpg|svg|yml|yaml|json|js|ts|md|rs|css|html)$)/i;

// Nomes aceitos depois de C:\Users\ (genéricos ou sintéticos). Comparação exata.
const USUARIO_OK = new Set([
  "you",
  "me",
  "user",
  "usuario",
  "usuário",
  "voce",
  "você",
  "nome",
  "name",
  "teste",
  "test",
  "exemplo",
  "example",
  "dono",
  "owner",
  "public",
  "default",
  "all users",
  "settings.json",
  "%username%",
  "<user>",
  "<nome>",
  "x",
  "alice",
  "ana",
  "jane",
  "tester",
  "sintetico",
  "foo",
  "dev",
  "",
]);

// Falsos positivos conhecidos. Cada um com motivo; `quando` limita pelo conteúdo da linha.
const EXCECOES = [
  {
    arq: /^LICENSE-ASSETS\.md$/,
    cat: "email",
    motivo: "contato público de licença do projeto original (upstream)",
  },
  {
    // Texto do ThirdPartyNotices.txt do ONNX Runtime v1.28.2, copiado sem alteração:
    // e-mails públicos de autores dos componentes (copyright), não dados do dono.
    arq: /^windows\/scripts\/licencas-extra\/onnxruntime\.txt$/,
    cat: "email",
    motivo:
      "contatos públicos de autores de componentes no texto de licença do ONNX Runtime (upstream)",
  },
  {
    arq: /^docs\/arquivadas\/releases\/releases-windows\.md$/,
    cat: "telefone",
    quando: /workflow|Preflight/i,
    motivo: "números de execução (run id) do GitHub Actions, não telefone",
  },
  {
    arq: /^docs\/superpowers\/plans\/2026-12-06-j16-web\.md$/,
    cat: "email",
    quando: /permitido\.com@/,
    motivo: "URL com usuário@host usada como exemplo de endereço recusado",
  },
  {
    arq: /^windows\/src-tauri\/src\/mail\/plan\.rs$/,
    cat: "email",
    quando: /something@something/,
    motivo: "comentário que descreve o formato de endereço, não um endereço",
  },
  {
    arq: /^windows\/src-tauri\/src\/web\//,
    cat: "email",
    quando: /permitido\.com@/,
    motivo: "idem: URL com usuário@host nos testes de recusa",
  },
  {
    arq: /^(windows\/src-tauri\/src\/web\/firefox\/|windows\/firefox-extension\/|docs\/)/,
    cat: "email",
    quando: /lumen-web@playertwo1\.github\.io/,
    motivo:
      "ID da extensão do Lumen no Firefox (formato de e-mail exigido pela Mozilla), não um endereço",
  },
];

// PENDENTE_DONO: achados conhecidos que ainda não foram tratados, por arquivo e categoria,
// sem o conteúdo. Está vazia: o caminho pessoal dos 2 docs do mailcraft foi trocado por
// %USERPROFILE% na J17. Se um dia voltar a ter itens, o teste abaixo falha quando um
// arquivo listado já estiver limpo, para a lista não virar lixo.
const PENDENTE_DONO = [];

function arquivos() {
  const saida = execFileSync("git", ["ls-files", "-z"], {
    cwd: raiz,
    encoding: "utf8",
    maxBuffer: 1 << 28,
  });
  return saida
    .split("\0")
    .filter(
      (f) =>
        f &&
        f !== ESTE_ARQUIVO &&
        EXT_TEXTO.test(f) &&
        DENTRO.some((r) => r.test(f)) &&
        !FORA.some((r) => r.test(f)),
    );
}

function varrer() {
  const achados = [];
  for (const arq of arquivos()) {
    let texto;
    try {
      texto = readFileSync(join(raiz, arq), "utf8");
    } catch {
      continue;
    }
    texto.split(/\r?\n/).forEach((linha, i) => {
      const marca = (cat) => {
        if (
          EXCECOES.some(
            (e) =>
              e.cat === cat &&
              e.arq.test(arq) &&
              (!e.quando || e.quando.test(linha)),
          )
        )
          return;
        achados.push({ arq, linha: i + 1, cat });
      };
      for (const [nome, re] of TOKENS) {
        const m = linha.match(re);
        if (m && !MARCA_FALSA.test(m[0])) marca(`token ${nome}`);
      }
      for (const re of [TELEFONE, TELEFONE_55]) {
        for (const m of linha.matchAll(re))
          if (!telefoneDeExemplo(m[0])) marca("telefone");
      }
      for (const m of linha.matchAll(EMAIL)) {
        const local = m[0].slice(0, m[0].indexOf("@"));
        if (
          DOMINIO_OK.test(m[1]) ||
          LOCAL_OK.test(local) ||
          NAO_EMAIL.test(m[1]) ||
          DOMINIO_FICTICIO.test(m[1])
        )
          continue;
        marca("email");
      }
      for (const m of linha.matchAll(CAMINHO)) {
        if (!USUARIO_OK.has(m[1].toLowerCase().replace(/[.,;)\]]+$/, "")))
          marca("caminho pessoal");
      }
    });
  }
  return achados;
}

const achados = varrer();
const ehPendente = (a) =>
  PENDENTE_DONO.some((p) => p.arq === a.arq && p.cat === a.cat);

test("o repositório versionado não tem token, telefone, e-mail nem caminho pessoal reais", () => {
  const novos = achados.filter((a) => !ehPendente(a));
  // Só arquivo, linha e categoria: o conteúdo nunca vai para a mensagem.
  const texto = novos.map((a) => `${a.arq}:${a.linha} (${a.cat})`).join("\n");
  assert.deepEqual(novos, [], `achados (sem o conteúdo):\n${texto}`);
});

test("a lista PENDENTE_DONO só tem arquivos que ainda têm o achado", () => {
  for (const p of PENDENTE_DONO) {
    assert.ok(
      achados.some((a) => a.arq === p.arq && a.cat === p.cat),
      `${p.arq} já está limpo: tire-o de PENDENTE_DONO`,
    );
  }
});

test("o detector reconhece dado com cara real (amostras sintéticas montadas na hora)", () => {
  const casos = [
    ["sk-" + "a".repeat(30), TOKENS[0][1]],
    ["ghp_" + "b".repeat(36), TOKENS[1][1]],
    ["github_pat_" + "c".repeat(40), TOKENS[2][1]],
    ["xoxb-" + "1".repeat(12) + "-zz", TOKENS[3][1]],
    ["AKIA" + "ABCDEFGHIJKLMNOP", TOKENS[4][1]],
    ["-----BEGIN RSA PRIVATE " + "KEY-----", TOKENS[5][1]],
    ["Bearer " + "c".repeat(40), TOKENS[6][1]],
  ];
  for (const [txt, re] of casos)
    assert.ok(re.test(txt), `o padrão ${re} deveria achar a amostra`);
  // Token real é aleatório e nunca traz as marcas de falso; o de fixture traz.
  assert.ok(!MARCA_FALSA.test("sk-Q7fZk2LmP9vXr4TnB8wYc1"));
  assert.ok(MARCA_FALSA.test("sk-secret-token-1234"));
  // Telefone: um completo e plausível é achado; os de exemplo não.
  assert.ok(
    !telefoneDeExemplo("(11) 98765-4321") &&
      telefoneDeExemplo("+55 11 90000-0000"),
  );
  assert.ok(
    telefoneDeExemplo("5599999999999") && telefoneDeExemplo("11 91234-5678"),
  );
  assert.ok(new RegExp(TELEFONE.source).test("(11) 98765-4321"));
  // E-mail: domínio de empresa real não passa; exemplo e JID passam.
  assert.ok(
    !DOMINIO_OK.test("empresa.com.br") &&
      !DOMINIO_FICTICIO.test("empresa.com.br"),
  );
  assert.ok(
    DOMINIO_OK.test("example.com") &&
      DOMINIO_OK.test("s.whatsapp.net") &&
      DOMINIO_OK.test("gmail.example"),
  );
  // Caminho: nome comum de pessoa não passa; "me" e "you" passam.
  assert.ok(!USUARIO_OK.has("carlos") && USUARIO_OK.has("me"));
});
