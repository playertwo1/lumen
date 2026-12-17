// NW-A.4 a NW-A.6: o fundo da extensão atende os pedidos do Lumen pela porta, só nas abas que o próprio Lumen
// abriu. Roda protocolo.js, acao.js e fundo.js num contexto com um `browser` falso (sem Firefox).

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import vm from "node:vm";

const aqui = dirname(fileURLToPath(import.meta.url));
const pasta = join(aqui, "..", "firefox-extension");
const codigo = ["protocolo.js", "acao.js", "fundo.js"]
  .map((f) => readFileSync(join(pasta, f), "utf8"))
  .join("\n");

// Um navegador falso: abas em memória, a porta com o host e os registros do que a extensão fez.
// `opcoes.aoBaixar(item)` muda o download que começa (o padrão conclui com 1234 bytes); `opcoes.href` é o endereço
// que a página tem no link.
function navegadorFalso(opcoes = {}) {
  let proximoId = 7;
  let ouvinteMensagem = null;
  const abas = new Map();
  const enviadas = [];
  const removidas = [];
  const scripts = [];
  // As injeções com `func` (as ações de NW-A.5): só os argumentos, a função fica na extensão.
  const funcoes = [];
  const criadas = [];
  const porta = {
    postMessage: (m) => enviadas.push(JSON.parse(JSON.stringify(m))),
    onMessage: { addListener: (f) => (porta.receber = f) },
    onDisconnect: { addListener: (f) => (porta.cair = f) },
  };
  const browser = {
    runtime: {
      connectNative: () => porta,
      onMessage: { addListener: (f) => (ouvinteMensagem = f) },
    },
    tabs: {
      create: async ({ url, active }) => {
        const aba = { id: proximoId++, url, status: "complete" };
        criadas.push({ url, active });
        abas.set(aba.id, aba);
        return aba;
      },
      get: async (id) => {
        const aba = abas.get(id);
        if (!aba) {
          throw new Error("aba inexistente");
        }
        return aba;
      },
      remove: async (id) => {
        removidas.push(id);
        abas.delete(id);
      },
      onRemoved: { addListener: () => {} },
      onUpdated: { addListener: () => {}, removeListener: () => {} },
    },
    scripting: {
      executeScript: async (alvo) => {
        if (alvo.func) {
          funcoes.push(JSON.parse(JSON.stringify(alvo.args)));
          if (alvo.args[0].tipo === "endereco") {
            return [
              {
                result: {
                  ok: true,
                  valor:
                    "href" in opcoes
                      ? opcoes.href
                      : "https://exemplo.com/relatorio.pdf",
                },
              },
            ];
          }
          return [{ result: { ok: true, valor: "stub" } }];
        }
        scripts.push(JSON.parse(JSON.stringify(alvo)));
        return [
          {
            result:
              'Page: sintetica\nURL: https://exemplo.com/\n@e1 [button] "Ok"',
          },
        ];
      },
    },
  };
  const downloadsChamados = [];
  const downloadsCancelados = [];
  const downloadsApagados = [];
  const itensDownload = new Map();
  let proximoDownload = 100;
  const aoBaixar =
    opcoes.aoBaixar ??
    ((item) => {
      item.state = "complete";
      item.fileSize = 1234;
      item.totalBytes = 1234;
    });
  browser.downloads = {
    download: async (opcoes_) => {
      downloadsChamados.push(JSON.parse(JSON.stringify(opcoes_)));
      const id = proximoDownload++;
      const item = {
        id,
        filename: `/fake/Downloads/${opcoes_.filename}`,
        state: "in_progress",
        fileSize: 0,
        totalBytes: -1,
        error: null,
      };
      itensDownload.set(id, item);
      aoBaixar(item);
      return id;
    },
    search: async ({ id }) =>
      itensDownload.has(id) ? [{ ...itensDownload.get(id) }] : [],
    cancel: async (id) => {
      downloadsCancelados.push(id);
    },
    removeFile: async (id) => {
      downloadsApagados.push(id);
    },
    erase: async ({ id }) => {
      itensDownload.delete(id);
    },
    onChanged: { addListener: () => {} },
  };
  const contexto = vm.createContext({ browser, setTimeout, clearTimeout });
  vm.runInContext(codigo, contexto);
  return {
    // O primeiro ping abre a porta, como o Hub ou a página de permissões fazem.
    conectar: () => contexto.browser && ouvinteMensagem({ tipo: "ping" }),
    porta,
    enviadas,
    removidas,
    scripts,
    funcoes,
    criadas,
    abas,
    downloads: {
      chamados: downloadsChamados,
      cancelados: downloadsCancelados,
      apagados: downloadsApagados,
      itens: itensDownload,
    },
  };
}

// As respostas aos pedidos do Lumen (o ping da porta não conta).
const respostas = (nav) => nav.enviadas.filter((m) => m.tipo !== "ping");

// Espera até a extensão responder `quantidade` pedidos (o atendimento é assíncrono).
async function esperarResposta(nav, quantidade) {
  for (let i = 0; i < 200 && respostas(nav).length < quantidade; i += 1) {
    await new Promise((resolver) => setImmediate(resolver));
  }
  return respostas(nav);
}

test("abrir: a aba abre em segundo plano e a resposta traz o id da aba", async () => {
  const nav = navegadorFalso();
  nav.conectar();
  nav.porta.receber({
    id: 1,
    tipo: "abrir",
    url: "https://exemplo.com/inicio",
  });
  const [resposta] = await esperarResposta(nav, 1);
  assert.deepEqual(nav.criadas, [
    { url: "https://exemplo.com/inicio", active: false },
  ]);
  assert.deepEqual(resposta, { id: 1, ok: true, aba: 7, pronta: true });
});

test("endereço que não é http nem https é recusado sem abrir aba", async () => {
  const nav = navegadorFalso();
  nav.conectar();
  nav.porta.receber({ id: 2, tipo: "abrir", url: "file:///C:/segredo.txt" });
  const [resposta] = await esperarResposta(nav, 1);
  assert.deepEqual(resposta, { id: 2, ok: false, erro: "endereco_recusado" });
  assert.equal(nav.criadas.length, 0);
});

test("url, snapshot e fechar só valem para abas que o Lumen abriu", async () => {
  const nav = navegadorFalso();
  nav.conectar();
  nav.porta.receber({ id: 3, tipo: "url", aba: 99 });
  nav.porta.receber({ id: 4, tipo: "snapshot", aba: 99 });
  nav.porta.receber({ id: 5, tipo: "fechar", aba: 99 });
  const todas = await esperarResposta(nav, 3);
  assert.deepEqual(todas, [
    { id: 3, ok: false, erro: "sem_aba" },
    { id: 4, ok: false, erro: "sem_aba" },
    { id: 5, ok: true },
  ]);
  assert.deepEqual(nav.removidas, []);
});

test("snapshot: roda o conteudo.js na aba aberta e devolve o texto", async () => {
  const nav = navegadorFalso();
  nav.conectar();
  nav.porta.receber({ id: 1, tipo: "abrir", url: "https://exemplo.com/" });
  await esperarResposta(nav, 1);
  nav.porta.receber({ id: 2, tipo: "snapshot", aba: 7 });
  const resposta = (await esperarResposta(nav, 2))[1];
  assert.equal(resposta.ok, true);
  assert.match(resposta.texto, /@e1 \[button\] "Ok"/);
  assert.deepEqual(nav.scripts, [
    { target: { tabId: 7 }, files: ["conteudo.js"] },
  ]);
});

test("fechar: a aba do Lumen some e a resposta é ok", async () => {
  const nav = navegadorFalso();
  nav.conectar();
  nav.porta.receber({ id: 1, tipo: "abrir", url: "https://exemplo.com/" });
  await esperarResposta(nav, 1);
  nav.porta.receber({ id: 2, tipo: "fechar", aba: 7 });
  const resposta = (await esperarResposta(nav, 2))[1];
  assert.deepEqual(resposta, { id: 2, ok: true });
  assert.deepEqual(nav.removidas, [7]);
});

test("tipo desconhecido é recusado", async () => {
  const nav = navegadorFalso();
  nav.conectar();
  nav.porta.receber({ id: 9, tipo: "apagar", aba: 7 });
  const [resposta] = await esperarResposta(nav, 1);
  assert.deepEqual(resposta, { id: 9, ok: false, erro: "tipo_desconhecido" });
});

test("porta que cai fecha as abas que o Lumen abriu", async () => {
  const nav = navegadorFalso();
  nav.conectar();
  nav.porta.receber({ id: 1, tipo: "abrir", url: "https://exemplo.com/" });
  await esperarResposta(nav, 1);
  nav.porta.cair();
  assert.deepEqual(nav.removidas, [7]);
});

test("pong de ping continua na fila de pings, não vira pedido", async () => {
  const nav = navegadorFalso();
  const ping = nav.conectar();
  nav.porta.receber({ tipo: "pong" });
  // O resultado vem de outro contexto (vm): compara pelo JSON, como o resto dos testes da extensão.
  assert.deepEqual(JSON.parse(JSON.stringify(await ping)), { tipo: "pong" });
  assert.deepEqual(nav.enviadas, [{ tipo: "ping" }]);
});

test("ações (NW-A.5): atributo, valor, clicar e preencher vão à aba pela função de acao.js", async () => {
  const nav = navegadorFalso();
  nav.conectar();
  nav.porta.receber({ id: 1, tipo: "abrir", url: "https://exemplo.com/" });
  await esperarResposta(nav, 1);
  nav.porta.receber({
    id: 2,
    tipo: "preencher",
    aba: 7,
    ref: "@e4",
    texto: "Ana",
  });
  const resposta = (await esperarResposta(nav, 2))[1];
  assert.deepEqual(resposta, { id: 2, ok: true, valor: "stub" });
  // A injeção leva só os argumentos (tipo, referência e texto), nunca o pedido inteiro.
  // `args` é uma lista com o pedido (sem a função, que fica na extensão).
  assert.deepEqual(nav.funcoes, [
    [{ tipo: "preencher", ref: "@e4", texto: "Ana" }],
  ]);
  // Nenhuma ação é uma injeção de arquivo: o conteudo.js só roda no snapshot.
  assert.deepEqual(nav.scripts, []);
});

test("ação numa aba que o Lumen não abriu é recusada sem injetar nada", async () => {
  const nav = navegadorFalso();
  nav.conectar();
  nav.porta.receber({ id: 3, tipo: "clicar", aba: 99, ref: "@e1" });
  const [resposta] = await esperarResposta(nav, 1);
  assert.deepEqual(resposta, { id: 3, ok: false, erro: "sem_aba" });
  assert.deepEqual(nav.funcoes, []);
});

// ── NW-A.6: baixar um link da aba pelo downloads.download ──

async function abrirAba(nav) {
  nav.conectar();
  nav.porta.receber({ id: 1, tipo: "abrir", url: "https://exemplo.com/" });
  await esperarResposta(nav, 1);
}

test("baixar: pede o download com a pasta Lumen, sem perguntar, e responde o caminho e os bytes", async () => {
  const nav = navegadorFalso();
  await abrirAba(nav);
  nav.porta.receber({
    id: 2,
    tipo: "baixar",
    aba: 7,
    ref: "@e2",
    nome: "Lumen/relatorio.pdf",
    limite: 5000,
  });
  const resposta = (await esperarResposta(nav, 2))[1];
  assert.deepEqual(resposta, {
    id: 2,
    ok: true,
    caminho: "/fake/Downloads/Lumen/relatorio.pdf",
    bytes: 1234,
  });
  assert.deepEqual(nav.downloads.chamados, [
    {
      url: "https://exemplo.com/relatorio.pdf",
      filename: "Lumen/relatorio.pdf",
      saveAs: false,
      conflictAction: "uniquify",
    },
  ]);
  // Só o endereço do link vai ao navegador: nada de abrir ou mostrar o arquivo.
  assert.deepEqual(nav.downloads.cancelados, []);
  assert.deepEqual(nav.downloads.apagados, []);
});

test("baixar: acima do limite recebido, cancela, apaga e responde grande_demais", async () => {
  const nav = navegadorFalso({
    aoBaixar: (item) => {
      item.state = "in_progress";
      item.fileSize = 999;
      item.totalBytes = 999;
    },
  });
  await abrirAba(nav);
  nav.porta.receber({
    id: 2,
    tipo: "baixar",
    aba: 7,
    ref: "@e2",
    nome: "Lumen/grande.pdf",
    limite: 500,
  });
  const resposta = (await esperarResposta(nav, 2))[1];
  assert.deepEqual(resposta, { id: 2, ok: false, erro: "grande_demais" });
  assert.deepEqual(nav.downloads.cancelados, [100]);
  assert.deepEqual(nav.downloads.apagados, [100]);
  assert.equal(nav.downloads.itens.has(100), false, "o registro foi apagado");
});

test("baixar: download que termina acima do limite também é apagado do disco", async () => {
  const nav = navegadorFalso({
    aoBaixar: (item) => {
      item.state = "complete";
      item.fileSize = 900;
      item.totalBytes = 900;
    },
  });
  await abrirAba(nav);
  nav.porta.receber({
    id: 2,
    tipo: "baixar",
    aba: 7,
    ref: "@e2",
    nome: "Lumen/grande.pdf",
    limite: 500,
  });
  const resposta = (await esperarResposta(nav, 2))[1];
  assert.deepEqual(resposta, { id: 2, ok: false, erro: "grande_demais" });
  assert.deepEqual(nav.downloads.apagados, [100]);
});

test("baixar: download interrompido responde interrompido e tira o registro", async () => {
  const nav = navegadorFalso({
    aoBaixar: (item) => {
      item.state = "interrupted";
      item.error = "NETWORK_FAILED";
    },
  });
  await abrirAba(nav);
  nav.porta.receber({
    id: 2,
    tipo: "baixar",
    aba: 7,
    ref: "@e2",
    nome: "Lumen/x.pdf",
    limite: 500,
  });
  const resposta = (await esperarResposta(nav, 2))[1];
  assert.deepEqual(resposta, { id: 2, ok: false, erro: "interrompido" });
  assert.equal(nav.downloads.itens.has(100), false);
});

test("baixar: endereço que não é http nem https é recusado antes de qualquer download", async () => {
  for (const href of [
    "javascript:alert(1)",
    "data:text/html,oi",
    "blob:https://exemplo.com/abc",
    "file:///C:/segredo.txt",
  ]) {
    const nav = navegadorFalso({ href });
    await abrirAba(nav);
    nav.porta.receber({
      id: 2,
      tipo: "baixar",
      aba: 7,
      ref: "@e2",
      nome: "Lumen/x.pdf",
      limite: 500,
    });
    const resposta = (await esperarResposta(nav, 2))[1];
    assert.deepEqual(
      resposta,
      { id: 2, ok: false, erro: "esquema_recusado" },
      href,
    );
    assert.deepEqual(nav.downloads.chamados, [], href);
  }
});

test("baixar: nome fora da pasta Lumen é recusado sem download", async () => {
  for (const nome of [
    "relatorio.pdf",
    "Lumen/../x.pdf",
    "Lumen/a\\b.pdf",
    "Outra/x.pdf",
    "Lumen/.oculto",
  ]) {
    const nav = navegadorFalso();
    await abrirAba(nav);
    nav.porta.receber({
      id: 2,
      tipo: "baixar",
      aba: 7,
      ref: "@e2",
      nome,
      limite: 500,
    });
    const resposta = (await esperarResposta(nav, 2))[1];
    assert.deepEqual(
      resposta,
      { id: 2, ok: false, erro: "nome_recusado" },
      nome,
    );
    assert.deepEqual(nav.downloads.chamados, [], nome);
  }
});

test("baixar: sem limite válido do Lumen, recusa", async () => {
  const nav = navegadorFalso();
  await abrirAba(nav);
  nav.porta.receber({
    id: 2,
    tipo: "baixar",
    aba: 7,
    ref: "@e2",
    nome: "Lumen/x.pdf",
  });
  const resposta = (await esperarResposta(nav, 2))[1];
  assert.deepEqual(resposta, { id: 2, ok: false, erro: "limite_invalido" });
  assert.deepEqual(nav.downloads.chamados, []);
});

test("baixar: link sem endereço (botão) e ref desconhecida não baixam", async () => {
  const nav = navegadorFalso({ href: null });
  await abrirAba(nav);
  nav.porta.receber({
    id: 2,
    tipo: "baixar",
    aba: 7,
    ref: "@e2",
    nome: "Lumen/x.pdf",
    limite: 500,
  });
  const resposta = (await esperarResposta(nav, 2))[1];
  assert.deepEqual(resposta, { id: 2, ok: false, erro: "sem_endereco" });
  assert.deepEqual(nav.downloads.chamados, []);
});

test("baixar numa aba que o Lumen não abriu é recusado sem baixar", async () => {
  const nav = navegadorFalso();
  nav.conectar();
  nav.porta.receber({
    id: 3,
    tipo: "baixar",
    aba: 99,
    ref: "@e2",
    nome: "Lumen/x.pdf",
    limite: 500,
  });
  const [resposta] = await esperarResposta(nav, 1);
  assert.deepEqual(resposta, { id: 3, ok: false, erro: "sem_aba" });
  assert.deepEqual(nav.downloads.chamados, []);
  assert.deepEqual(nav.funcoes, []);
});
