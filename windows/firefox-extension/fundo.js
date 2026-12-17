// Fundo da extensão do Lumen (Firefox, MV3 com background.scripts).
// A porta com o host nativo só é aberta quando alguém pede (a página de permissões
// ou, depois, o Lumen). Não há timer de reconexão: se a porta cair, a próxima
// conexão acontece no próximo pedido.
//
// NW-A.4: o Lumen também manda pedidos pela porta, `{id, tipo, ...}`, e espera a resposta
// `{id, ok: true, ...}` ou `{id, ok: false, erro: "codigo"}`. Só as abas que o próprio Lumen abriu
// podem ser lidas ou fechadas por ele; quando a porta cai, essas abas são fechadas.
// NW-A.6: `baixar` pede o download de um link da aba com downloads.download (pasta Downloads\Lumen, sem
// perguntar, sem abrir nem mostrar o arquivo) e espera o fim; o Lumen confere o caminho depois.

// Porta nula = desconectado; a próxima chamada de conectar() abre outra.
let porta = null;
// Respostas esperando o host (uma por pedido de ping, na ordem).
const esperando = [];
// Abas abertas a pedido do Lumen.
const abasDoLumen = new Set();
// Até quando esperar uma aba carregar (o Lumen espera um pouco mais).
const PRAZO_CARREGAR_MS = 15000;
const TIPOS_DE_PEDIDO = new Set([
  "abrir",
  "url",
  "esperar",
  "snapshot",
  "fechar",
  // NW-A.5: ações sobre a aba, pela função lumenOperar (acao.js).
  "atributo",
  "valor",
  "clicar",
  "preencher",
  // NW-A.6: o download de um link (baixar).
  "baixar",
]);
// Até quando esperar um download terminar. O Lumen espera 90 s; a extensão desiste antes e limpa o que ficou.
const PRAZO_DOWNLOAD_MS = 80000;
// Um olhar por download em curso: id do download -> função que confere o estado dele.
const vigiados = new Map();
let ouvindoDownloads = false;

browser.tabs.onRemoved.addListener((id) => abasDoLumen.delete(id));

function conectar() {
  if (porta) {
    return porta;
  }
  porta = browser.runtime.connectNative("lumen_web");
  porta.onMessage.addListener(receber);
  porta.onDisconnect.addListener(desconectar);
  return porta;
}

function desconectar() {
  porta = null;
  for (const responder of esperando.splice(0)) {
    responder({ tipo: "erro", motivo: "lumen_fechado" });
  }
  // Sem o Lumen, nenhuma aba que ele abriu fica aberta.
  const abas = [...abasDoLumen];
  abasDoLumen.clear();
  for (const id of abas) {
    browser.tabs.remove(id).catch(() => {});
  }
}

function receber(resposta) {
  if (ehPedidoDoLumen(resposta)) {
    atender(resposta);
    return;
  }
  const responder = esperando.shift();
  if (!responder) {
    return;
  }
  responder(traduzir(resposta));
}

function ehPedidoDoLumen(mensagem) {
  return (
    mensagem !== null &&
    typeof mensagem === "object" &&
    Number.isInteger(mensagem.id) &&
    typeof mensagem.tipo === "string"
  );
}

function pingar() {
  return new Promise((responder) => {
    esperando.push(responder);
    try {
      conectar().postMessage({ tipo: "ping" });
    } catch (_erro) {
      // Host ausente ou porta recusada: o pedido termina como "Lumen fechado".
      desconectar();
    }
  });
}

function enviar(mensagem) {
  if (porta) {
    porta.postMessage(mensagem);
  }
}

async function atender(pedido) {
  let corpo;
  try {
    corpo = TIPOS_DE_PEDIDO.has(pedido.tipo)
      ? await executar(pedido)
      : { ok: false, erro: "tipo_desconhecido" };
  } catch (erro) {
    corpo = { ok: false, erro: codigoDeErro(erro) };
  }
  enviar({ id: pedido.id, ...corpo });
}

async function executar(pedido) {
  switch (pedido.tipo) {
    case "abrir": {
      const url = enderecoPermitido(pedido.url);
      const aba = await browser.tabs.create({ url, active: false });
      abasDoLumen.add(aba.id);
      const pronta = await esperarCarregada(aba.id, PRAZO_CARREGAR_MS);
      return { ok: true, aba: aba.id, pronta };
    }
    case "url": {
      const aba = await browser.tabs.get(abaDoLumen(pedido));
      return { ok: true, url: aba.url || "" };
    }
    case "esperar": {
      const pronta = await esperarCarregada(
        abaDoLumen(pedido),
        PRAZO_CARREGAR_MS,
      );
      return { ok: true, pronta };
    }
    case "snapshot": {
      const aba = abaDoLumen(pedido);
      const [resultado] = await browser.scripting.executeScript({
        target: { tabId: aba },
        files: ["conteudo.js"],
      });
      const texto = resultado ? resultado.result : undefined;
      if (typeof texto !== "string") {
        throw recusa("falha_snapshot");
      }
      return { ok: true, texto };
    }
    case "fechar": {
      const id = pedido.aba;
      if (abasDoLumen.has(id)) {
        abasDoLumen.delete(id);
        await browser.tabs.remove(id).catch(() => {});
      }
      return { ok: true };
    }
    case "atributo":
    case "valor":
    case "clicar":
    case "preencher":
      return operar(pedido);
    case "baixar":
      return baixar(pedido);
    default:
      throw recusa("tipo_desconhecido");
  }
}

// NW-A.5: uma ação na aba que o Lumen abriu. A função lumenOperar (acao.js) age sobre a referência do último
// snapshot; sem o mapa de referências no escopo da aba, ela recusa com ref_desconhecida.
async function operar(pedido) {
  const aba = abaDoLumen(pedido);
  const [resultado] = await browser.scripting.executeScript({
    target: { tabId: aba },
    func: lumenOperar,
    args: [
      {
        tipo: pedido.tipo,
        ref: pedido.ref,
        nome: pedido.nome,
        texto: pedido.texto,
      },
    ],
  });
  const corpo = resultado ? resultado.result : undefined;
  if (!corpo || typeof corpo !== "object") {
    throw recusa("falha_operacao");
  }
  return corpo;
}

// NW-A.6: baixa o link `ref` da aba. Só `http`/`https`; o nome vai como `Lumen/<nome>`, sempre na pasta Lumen do
// Downloads. Acima do `limite` (bytes, enviado pelo Lumen), o download é cancelado e apagado.
async function baixar(pedido) {
  const aba = abaDoLumen(pedido);
  const nome = nomeDoLumen(pedido.nome);
  const limite = pedido.limite;
  if (!Number.isInteger(limite) || limite <= 0) {
    throw recusa("limite_invalido");
  }
  const url = await enderecoDoLink(aba, pedido.ref);
  ouvirDownloads();
  let id;
  try {
    id = await browser.downloads.download({
      url,
      filename: nome,
      saveAs: false,
      conflictAction: "uniquify",
    });
  } catch (_erro) {
    throw recusa("download_recusado");
  }
  const desfecho = await acompanharDownload(id, limite);
  if (desfecho === "completo") {
    const [item] = await browser.downloads.search({ id });
    if (!item || typeof item.filename !== "string" || item.filename === "") {
      throw recusa("falha_download");
    }
    return {
      ok: true,
      caminho: item.filename,
      bytes: Number(item.fileSize) || 0,
    };
  }
  await descartarDownload(id);
  throw recusa(desfecho === "prazo" ? "lento" : desfecho);
}

// O endereço do link `ref`, pelo mapa do último snapshot (lumenOperar, acao.js). Sem endereço http/https, recusa.
async function enderecoDoLink(aba, ref) {
  const [resultado] = await browser.scripting.executeScript({
    target: { tabId: aba },
    func: lumenOperar,
    args: [{ tipo: "endereco", ref }],
  });
  const corpo = resultado ? resultado.result : undefined;
  if (!corpo || typeof corpo !== "object") {
    throw recusa("falha_operacao");
  }
  if (corpo.ok !== true) {
    throw recusa(
      typeof corpo.erro === "string" ? corpo.erro : "falha_operacao",
    );
  }
  if (typeof corpo.valor !== "string" || corpo.valor === "") {
    throw recusa("sem_endereco");
  }
  const url = corpo.valor;
  if (url.length > 2000 || !/^https?:\/\//i.test(url)) {
    throw recusa("esquema_recusado");
  }
  return url;
}

// O nome que o Lumen manda: `Lumen/<nome>`, sem barra no nome, sem `..`, sem ponto no começo.
function nomeDoLumen(nome) {
  if (
    typeof nome !== "string" ||
    nome.length > 130 ||
    !nome.startsWith("Lumen/")
  ) {
    throw recusa("nome_recusado");
  }
  const base = nome.slice("Lumen/".length);
  if (
    base === "" ||
    base.startsWith(".") ||
    base.includes("..") ||
    /[\\/:*?"<>|]/.test(base) ||
    [...base].some((c) => c.charCodeAt(0) < 32)
  ) {
    throw recusa("nome_recusado");
  }
  return nome;
}

function ouvirDownloads() {
  if (ouvindoDownloads) {
    return;
  }
  ouvindoDownloads = true;
  browser.downloads.onChanged.addListener((mudanca) => {
    const olhar = vigiados.get(mudanca.id);
    if (olhar) {
      olhar();
    }
  });
}

// Espera o download `id` terminar: "completo", "interrompido", "grande_demais" ou "prazo".
function acompanharDownload(id, limite) {
  return new Promise((resolver) => {
    let encerrado = false;
    let pararRelogio = () => {};
    const encerrar = (desfecho) => {
      if (encerrado) {
        return;
      }
      encerrado = true;
      pararRelogio();
      vigiados.delete(id);
      resolver(desfecho);
    };
    const olhar = () => {
      browser.downloads.search({ id }).then(
        ([item]) => {
          const desfecho = desfechoDoDownload(item, limite);
          if (desfecho) {
            encerrar(desfecho);
          }
        },
        () => encerrar("interrompido"),
      );
    };
    pararRelogio = relogioDoFundo(PRAZO_DOWNLOAD_MS, () => encerrar("prazo"));
    vigiados.set(id, olhar);
    olhar();
  });
}

function desfechoDoDownload(item, limite) {
  if (!item || item.error || item.state === "interrupted") {
    return "interrompido";
  }
  // O maior entre o tamanho até agora e o total (o total pode ser -1, desconhecido).
  const tamanho = Math.max(
    Number(item.fileSize) || 0,
    Number(item.totalBytes) || 0,
  );
  if (tamanho > limite) {
    return "grande_demais";
  }
  return item.state === "complete" ? "completo" : null;
}

// Cancela, apaga o arquivo que ficou e tira o registro do download. Cada passo é tentativa: o que falhar, falhou.
async function descartarDownload(id) {
  await tentar(() => browser.downloads.cancel(id));
  await tentar(() => browser.downloads.removeFile(id));
  await tentar(() => browser.downloads.erase({ id }));
}

async function tentar(acao) {
  try {
    await acao();
  } catch (_erro) {
    // Sem efeito: o download pode já ter terminado ou sumido.
  }
}

function enderecoPermitido(url) {
  if (
    typeof url !== "string" ||
    url.length > 2000 ||
    !/^https?:\/\//i.test(url)
  ) {
    throw recusa("endereco_recusado");
  }
  return url;
}

function abaDoLumen(pedido) {
  if (!Number.isInteger(pedido.aba) || !abasDoLumen.has(pedido.aba)) {
    throw recusa("sem_aba");
  }
  return pedido.aba;
}

// O relógio das esperas do fundo (uma aba carregar, um download terminar). Devolve a função que o cancela.
function relogioDoFundo(prazoMs, aoPassar) {
  const relogio = setTimeout(aoPassar, prazoMs);
  return () => clearTimeout(relogio);
}

// Espera a aba terminar de carregar, até `prazoMs`. Devolve true se terminou a tempo.
function esperarCarregada(aba, prazoMs) {
  return new Promise((resolver) => {
    let encerrada = false;
    let pararRelogio = () => {};
    const encerrar = (pronta) => {
      if (encerrada) {
        return;
      }
      encerrada = true;
      pararRelogio();
      browser.tabs.onUpdated.removeListener(ouvir);
      resolver(pronta);
    };
    const ouvir = (id, mudanca) => {
      if (id === aba && mudanca.status === "complete") {
        encerrar(true);
      }
    };
    browser.tabs.onUpdated.addListener(ouvir);
    pararRelogio = relogioDoFundo(prazoMs, () => encerrar(false));
    // A aba pode ter terminado antes do ouvinte existir.
    browser.tabs.get(aba).then(
      (atual) => {
        if (atual.status === "complete") {
          encerrar(true);
        }
      },
      () => encerrar(false),
    );
  });
}

function recusa(codigo) {
  const falha = new Error("pedido recusado");
  falha.codigo = codigo;
  return falha;
}

function codigoDeErro(falha) {
  return falha && typeof falha.codigo === "string" ? falha.codigo : "falha";
}

browser.runtime.onMessage.addListener((mensagem) => {
  if (mensagem && mensagem.tipo === "ping") {
    return pingar();
  }
  return undefined;
});
