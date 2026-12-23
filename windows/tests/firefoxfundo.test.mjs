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
const codigo = ["protocolo.js", "origens.js", "acao.js", "fundo.js"]
  .map((f) => readFileSync(join(pasta, f), "utf8"))
  .join("\n");

// Um navegador falso: abas em memória, a porta com o host e os registros do que a extensão fez.
// `opcoes.aoBaixar(item)` muda o download que começa (o padrão conclui com 1234 bytes); `opcoes.href` é o endereço
// que a página tem no link. NW-A.7: `opcoes.dominios` e `opcoes.todos` são o que o Lumen manda em cada pedido (padrão:
// a lista do exemplo.com, sem "Todos os sites"); `opcoes.concedidas` são as origens que o Firefox já deu (padrão:
// `<all_urls>`). `permissoes.concedidas` pode mudar depois, para simular a permissão retirada.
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
  const permissoes = { concedidas: opcoes.concedidas ?? ["<all_urls>"] };
  const escopoPadrao = {
    dominios: opcoes.dominios ?? ["exemplo.com"],
    todos: opcoes.todos ?? false,
  };
  // Cada pedido do Lumen chega com a lista e "Todos os sites", como o Lumen manda; o pedido que já traz os campos
  // (os testes de NW-A.7) fica como está.
  const comEscopo = (m) =>
    m !== null &&
    typeof m === "object" &&
    Number.isInteger(m.id) &&
    typeof m.tipo === "string" &&
    m.tipo !== "ping"
      ? { ...escopoPadrao, ...m }
      : m;
  const porta = {
    postMessage: (m) => enviadas.push(JSON.parse(JSON.stringify(m))),
    onMessage: {
      addListener: (f) => (porta.receber = (m) => f(comEscopo(m))),
    },
    onDisconnect: { addListener: (f) => (porta.cair = f) },
  };
  // NW-A.8: cada connectNative fica registrado; e o `storage.local` guarda o que a extensão grava (permitir).
  const conexoes = [];
  const guardados = {};
  // Os alarmes que a extensão marca (a reconexão) e o ouvinte que os recebe.
  const alarmes = [];
  let ouvinteAlarme = null;
  const browser = {
    alarms: {
      create: (nome, info) => alarmes.push({ nome, ...info }),
      onAlarm: { addListener: (f) => (ouvinteAlarme = f) },
    },
    runtime: {
      connectNative: (nome) => {
        conexoes.push(nome);
        return porta;
      },
      getURL: (caminho) => `moz-extension://lumen/${caminho}`,
      onMessage: { addListener: (f) => (ouvinteMensagem = f) },
    },
    storage: {
      local: {
        set: async (valores) => {
          Object.assign(guardados, JSON.parse(JSON.stringify(valores)));
        },
        get: async (chave) =>
          chave in guardados ? { [chave]: guardados[chave] } : {},
      },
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
  // NW-A.7: a permissão do Firefox para as origens pedidas. `<all_urls>` concedido cobre qualquer origem.
  browser.permissions = {
    contains: async ({ origins }) =>
      origins.every(
        (o) =>
          permissoes.concedidas.includes(o) ||
          permissoes.concedidas.includes("<all_urls>"),
      ),
  };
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
  // `URL` é da plataforma (no Firefox existe no escopo da extensão); o contexto vm só tem o que é do JavaScript.
  const contexto = vm.createContext({
    browser,
    setTimeout,
    clearTimeout,
    URL,
  });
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
    permissoes,
    conexoes,
    guardados,
    alarmes,
    disparar: (nome) => ouvinteAlarme({ name: nome }),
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
  // As respostas chegam em ordem de término (cada pedido é uma promessa); compara-se pelo id.
  const todas = (await esperarResposta(nav, 3)).sort((a, b) => a.id - b.id);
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

test("porta que cai marca a reconexão em 1 minuto, e o alarme abre outra porta", () => {
  const nav = navegadorFalso();
  const antes = nav.conexoes.length;
  nav.porta.cair();
  assert.deepEqual(nav.alarmes.at(-1), {
    nome: "lumen-reconectar",
    delayInMinutes: 1,
  });
  nav.disparar("lumen-reconectar");
  assert.equal(nav.conexoes.length, antes + 1);
  // Com a porta aberta, um alarme repetido não abre outra.
  nav.disparar("lumen-reconectar");
  assert.equal(nav.conexoes.length, antes + 1);
  // Outro alarme não reconecta.
  nav.porta.cair();
  nav.disparar("outro");
  assert.equal(nav.conexoes.length, antes + 1);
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

test("baixar: stream sem Content-Length (-1) acima do limite via bytesReceived cancela como grande_demais", async () => {
  const nav = navegadorFalso({
    aoBaixar: (item) => {
      item.state = "in_progress";
      item.fileSize = -1;
      item.totalBytes = -1;
      item.bytesReceived = 650;
    },
  });
  await abrirAba(nav);
  nav.porta.receber({
    id: 2,
    tipo: "baixar",
    aba: 7,
    ref: "@e2",
    nome: "Lumen/stream.bin",
    limite: 500,
  });
  const resposta = (await esperarResposta(nav, 2))[1];
  assert.deepEqual(resposta, { id: 2, ok: false, erro: "grande_demais" });
  assert.deepEqual(nav.downloads.cancelados, [100]);
  assert.deepEqual(nav.downloads.apagados, [100]);
});

test("baixar: stream sem onChanged detecta crescimento progressivo de bytesReceived via poll", async () => {
  const nav = navegadorFalso({
    aoBaixar: (item) => {
      item.state = "in_progress";
      item.fileSize = -1;
      item.totalBytes = -1;
      item.bytesReceived = 100;
      setTimeout(() => {
        item.bytesReceived = 700;
      }, 30);
    },
  });
  await abrirAba(nav);
  nav.porta.receber({
    id: 2,
    tipo: "baixar",
    aba: 7,
    ref: "@e2",
    nome: "Lumen/progressivo.bin",
    limite: 500,
  });
  await new Promise((r) => setTimeout(r, 350));
  const resposta = (await esperarResposta(nav, 2))[1];
  assert.deepEqual(resposta, { id: 2, ok: false, erro: "grande_demais" });
  assert.deepEqual(nav.downloads.cancelados, [100]);
  assert.deepEqual(nav.downloads.apagados, [100]);
});

test("baixar: conclusão com fileSize -1 devolve bytes não-negativo usando bytesReceived", async () => {
  const nav = navegadorFalso({
    aoBaixar: (item) => {
      item.state = "complete";
      item.fileSize = -1;
      item.totalBytes = -1;
      item.bytesReceived = 321;
    },
  });
  await abrirAba(nav);
  nav.porta.receber({
    id: 2,
    tipo: "baixar",
    aba: 7,
    ref: "@e2",
    nome: "Lumen/ok.bin",
    limite: 500,
  });
  const resposta = (await esperarResposta(nav, 2))[1];
  assert.equal(resposta.ok, true);
  assert.equal(resposta.bytes, 321);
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

test("baixar: link de um site fora da lista é recusado sem download", async () => {
  const nav = navegadorFalso({ href: "https://outro.com/relatorio.pdf" });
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
  assert.deepEqual(resposta, {
    id: 2,
    ok: false,
    erro: "dominio_fora_da_lista",
  });
  assert.deepEqual(nav.downloads.chamados, []);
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

// ── NW-A.7: a lista de domínios e "Todos os sites" também valem na extensão, antes de cada operação ──

test("NW-A.7: sem a permissão do Firefox para o site, abrir é recusado e a aba não existe", async () => {
  const nav = navegadorFalso({ concedidas: [] });
  nav.conectar();
  nav.porta.receber({
    id: 1,
    tipo: "abrir",
    url: "https://exemplo.com/",
    dominios: ["exemplo.com"],
    todos: false,
  });
  const [resposta] = await esperarResposta(nav, 1);
  assert.deepEqual(resposta, { id: 1, ok: false, erro: "sem_permissao" });
  assert.deepEqual(nav.criadas, []);
});

test("NW-A.7: domínio que não está na lista é recusado, mesmo com a permissão do Firefox", async () => {
  const nav = navegadorFalso({ dominios: ["outro.com"] });
  nav.conectar();
  nav.porta.receber({ id: 1, tipo: "abrir", url: "https://exemplo.com/" });
  const [resposta] = await esperarResposta(nav, 1);
  assert.deepEqual(resposta, {
    id: 1,
    ok: false,
    erro: "dominio_fora_da_lista",
  });
  assert.deepEqual(nav.criadas, []);
});

test("NW-A.7: a lista vale para o domínio e os subdomínios, com a permissão do site", async () => {
  const nav = navegadorFalso({ concedidas: ["*://*.exemplo.com/*"] });
  nav.conectar();
  nav.porta.receber({
    id: 1,
    tipo: "abrir",
    url: "https://loja.exemplo.com/produto",
  });
  const [resposta] = await esperarResposta(nav, 1);
  assert.equal(resposta.ok, true);
  assert.deepEqual(nav.criadas, [
    { url: "https://loja.exemplo.com/produto", active: false },
  ]);
});

test("NW-A.7: 'Todos os sites' com <all_urls> concedido deixa abrir um site fora da lista", async () => {
  const nav = navegadorFalso({ dominios: [], todos: true });
  nav.conectar();
  nav.porta.receber({ id: 1, tipo: "abrir", url: "https://outro-site.org/" });
  const [resposta] = await esperarResposta(nav, 1);
  assert.equal(resposta.ok, true);
  assert.equal(nav.criadas.length, 1);
});

test("NW-A.7: 'Todos os sites' sem <all_urls> concedido continua recusado por permissão", async () => {
  const nav = navegadorFalso({
    dominios: [],
    todos: true,
    concedidas: ["*://*.exemplo.com/*"],
  });
  nav.conectar();
  nav.porta.receber({ id: 1, tipo: "abrir", url: "https://outro-site.org/" });
  const [resposta] = await esperarResposta(nav, 1);
  assert.deepEqual(resposta, { id: 1, ok: false, erro: "sem_permissao" });
  assert.deepEqual(nav.criadas, []);
});

test("NW-A.7: 'Todos os sites' mantém a rede local e o próprio computador recusados", async () => {
  const enderecos = [
    "http://localhost:8080/",
    "http://127.0.0.1/",
    "http://10.0.0.5/",
    "http://192.168.1.20/",
    "http://172.16.4.1/",
    "http://169.254.10.1/",
    "http://0.0.0.0/",
    "http://[::1]/",
    "http://[fd00::5]/",
    "http://[::ffff:127.0.0.1]/",
    "http://meu-pc.local/",
  ];
  for (const url of enderecos) {
    // <all_urls> concedido: só a regra de rede local recusa aqui.
    const nav = navegadorFalso({ dominios: [], todos: true });
    nav.conectar();
    nav.porta.receber({ id: 1, tipo: "abrir", url });
    const [resposta] = await esperarResposta(nav, 1);
    assert.deepEqual(
      resposta,
      { id: 1, ok: false, erro: "dominio_fora_da_lista" },
      url,
    );
    assert.deepEqual(nav.criadas, [], url);
  }
});

test("NW-A.7: 'Todos os sites' deixa passar endereço público numérico (a rede local não recusa tudo)", async () => {
  for (const url of ["http://8.8.8.8/", "http://172.32.0.1/"]) {
    const nav = navegadorFalso({ dominios: [], todos: true });
    nav.conectar();
    nav.porta.receber({ id: 1, tipo: "abrir", url });
    const [resposta] = await esperarResposta(nav, 1);
    assert.equal(resposta.ok, true, url);
  }
});

test("NW-A.7: só o valor true liga 'Todos os sites'; outro valor vale como desligado", async () => {
  const nav = navegadorFalso({ dominios: [], todos: "sim" });
  nav.conectar();
  nav.porta.receber({ id: 1, tipo: "abrir", url: "https://outro-site.org/" });
  const [resposta] = await esperarResposta(nav, 1);
  assert.deepEqual(resposta, {
    id: 1,
    ok: false,
    erro: "dominio_fora_da_lista",
  });
});

test("NW-A.7, checkpoint da extensão: mesmo com a lista que o Lumen mandou, a aba que saiu dela não é lida", async () => {
  const nav = navegadorFalso({ dominios: ["exemplo.com"] });
  await abrirAba(nav);
  // A aba foi redirecionada para fora da lista depois de aberta.
  nav.abas.get(7).url = "https://outro.org/";
  nav.porta.receber({
    id: 2,
    tipo: "snapshot",
    aba: 7,
    dominios: ["exemplo.com"],
    todos: false,
  });
  const resposta = (await esperarResposta(nav, 2))[1];
  assert.deepEqual(resposta, {
    id: 2,
    ok: false,
    erro: "dominio_fora_da_lista",
  });
  assert.deepEqual(nav.scripts, []);
});

test("NW-A.7: toda operação numa aba confere a permissão antes de agir; fechar não confere", async () => {
  const nav = navegadorFalso();
  await abrirAba(nav);
  // A permissão do site foi retirada no Firefox depois que a aba abriu.
  nav.permissoes.concedidas = [];
  const operacoes = [
    { tipo: "url" },
    { tipo: "esperar" },
    { tipo: "snapshot" },
    { tipo: "atributo", ref: "@e2", nome: "href" },
    { tipo: "valor", ref: "@e2" },
    { tipo: "clicar", ref: "@e2" },
    { tipo: "preencher", ref: "@e2", texto: "x" },
    { tipo: "baixar", ref: "@e2", nome: "Lumen/x.pdf", limite: 500 },
  ];
  for (const [i, op] of operacoes.entries()) {
    nav.porta.receber({ id: 10 + i, aba: 7, ...op });
  }
  const recusadas = (await esperarResposta(nav, 1 + operacoes.length)).slice(1);
  assert.deepEqual(
    recusadas.sort((a, b) => a.id - b.id),
    operacoes.map((_, i) => ({ id: 10 + i, ok: false, erro: "sem_permissao" })),
  );
  assert.deepEqual(nav.funcoes, []);
  assert.deepEqual(nav.scripts, []);
  assert.deepEqual(nav.downloads.chamados, []);

  nav.porta.receber({ id: 30, tipo: "fechar", aba: 7 });
  await esperarResposta(nav, 2 + operacoes.length);
  assert.deepEqual(
    respostas(nav).find((r) => r.id === 30),
    { id: 30, ok: true },
  );
  assert.deepEqual(nav.removidas, [7]);
});

// NW-A.8: o estado do Hub (ping) e a página de permissões (permitir). O Lumen manda a lista em cada pedido.

test("NW-A.8: a extensão abre a porta ao carregar, sem nenhum pedido", () => {
  const nav = navegadorFalso();
  assert.deepEqual(nav.conexoes, ["lumen_web"]);
  assert.deepEqual(nav.enviadas, []);
});

test("NW-A.8: ping com a permissão da lista responde permitido true", async () => {
  const nav = navegadorFalso({ concedidas: ["*://*.exemplo.com/*"] });
  nav.conectar();
  nav.porta.receber({
    id: 1,
    tipo: "ping",
    dominios: ["exemplo.com"],
    todos: false,
  });
  const [resposta] = await esperarResposta(nav, 1);
  assert.deepEqual(resposta, { id: 1, ok: true, permitido: true });
});

test("NW-A.8: ping sem a permissão do Firefox responde permitido false", async () => {
  const nav = navegadorFalso({ concedidas: [] });
  nav.porta.receber({
    id: 2,
    tipo: "ping",
    dominios: ["exemplo.com"],
    todos: false,
  });
  const [resposta] = await esperarResposta(nav, 1);
  assert.deepEqual(resposta, { id: 2, ok: true, permitido: false });
});

test("NW-A.8: ping com a lista parcialmente permitida responde false", async () => {
  const nav = navegadorFalso({ concedidas: ["*://*.exemplo.com/*"] });
  nav.porta.receber({
    id: 3,
    tipo: "ping",
    dominios: ["exemplo.com", "outro.com"],
    todos: false,
  });
  const [resposta] = await esperarResposta(nav, 1);
  assert.deepEqual(resposta, { id: 3, ok: true, permitido: false });
});

test("NW-A.8: 'Todos os sites' com <all_urls> concedido responde permitido true, mesmo sem lista", async () => {
  const nav = navegadorFalso({ concedidas: ["<all_urls>"] });
  nav.porta.receber({ id: 4, tipo: "ping", dominios: [], todos: true });
  const [resposta] = await esperarResposta(nav, 1);
  assert.deepEqual(resposta, { id: 4, ok: true, permitido: true });
});

test("NW-A.8: lista vazia sem 'Todos os sites' não tem o que permitir, então false", async () => {
  const nav = navegadorFalso({ concedidas: ["<all_urls>"] });
  nav.porta.receber({ id: 5, tipo: "ping", dominios: [], todos: false });
  const [resposta] = await esperarResposta(nav, 1);
  assert.deepEqual(resposta, { id: 5, ok: true, permitido: false });
});

test("NW-A.8: ping com lista fora do formato é recusado, sem olhar permissão", async () => {
  const nav = navegadorFalso();
  nav.porta.receber({
    id: 6,
    tipo: "ping",
    dominios: "exemplo.com",
    todos: false,
  });
  const [resposta] = await esperarResposta(nav, 1);
  assert.deepEqual(resposta, { id: 6, ok: false, erro: "lista_invalida" });
});

test("NW-A.8: ping nunca abre aba", async () => {
  const nav = navegadorFalso();
  nav.porta.receber({
    id: 7,
    tipo: "ping",
    dominios: ["exemplo.com"],
    todos: false,
  });
  await esperarResposta(nav, 1);
  assert.deepEqual(nav.criadas, []);
});

test("NW-A.8: permitir guarda a lista e abre a página de permissões, sem pedir permissão sozinho", async () => {
  const nav = navegadorFalso({ concedidas: [] });
  nav.porta.receber({
    id: 8,
    tipo: "permitir",
    dominios: ["exemplo.com", "loja.exemplo.com"],
    todos: false,
  });
  const [resposta] = await esperarResposta(nav, 1);
  assert.deepEqual(resposta, { id: 8, ok: true });
  assert.deepEqual(nav.guardados, {
    pedidoPermissoes: {
      dominios: ["exemplo.com", "loja.exemplo.com"],
      todos: false,
    },
  });
  assert.deepEqual(nav.criadas, [
    { url: "moz-extension://lumen/pagina-permissoes.html", active: true },
  ]);
  // A extensão não pede a permissão: o clique do dono na página é que pede.
  assert.deepEqual(nav.permissoes.concedidas, []);
});

test("NW-A.8: permitir com 'Todos os sites' guarda todos true, sem lista", async () => {
  const nav = navegadorFalso();
  nav.porta.receber({ id: 9, tipo: "permitir", dominios: [], todos: true });
  const [resposta] = await esperarResposta(nav, 1);
  assert.deepEqual(resposta, { id: 9, ok: true });
  assert.deepEqual(nav.guardados.pedidoPermissoes, {
    dominios: [],
    todos: true,
  });
});

test("NW-A.8: permitir sem lista e sem 'Todos os sites' é recusado, sem aba", async () => {
  const nav = navegadorFalso();
  nav.porta.receber({ id: 10, tipo: "permitir", dominios: [], todos: false });
  const [resposta] = await esperarResposta(nav, 1);
  assert.deepEqual(resposta, { id: 10, ok: false, erro: "sem_sites" });
  assert.deepEqual(nav.criadas, []);
  assert.equal("pedidoPermissoes" in nav.guardados, false);
});

test("NW-A.8: permitir com um domínio fora do formato é recusado, sem guardar nada", async () => {
  const nav = navegadorFalso();
  nav.porta.receber({ id: 11, tipo: "permitir", dominios: [""], todos: false });
  const [resposta] = await esperarResposta(nav, 1);
  assert.deepEqual(resposta, { id: 11, ok: false, erro: "lista_invalida" });
  assert.equal("pedidoPermissoes" in nav.guardados, false);
});
