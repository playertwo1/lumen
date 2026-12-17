// Fundo da extensão do Lumen (Firefox, MV3 com background.scripts).
// A porta com o host nativo só é aberta quando alguém pede (a página de permissões
// ou, depois, o Lumen). Não há timer de reconexão: se a porta cair, a próxima
// conexão acontece no próximo pedido.
//
// NW-A.4: o Lumen também manda pedidos pela porta, `{id, tipo, ...}`, e espera a resposta
// `{id, ok: true, ...}` ou `{id, ok: false, erro: "codigo"}`. Só as abas que o próprio Lumen abriu
// podem ser lidas ou fechadas por ele; quando a porta cai, essas abas são fechadas.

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
]);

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

// Espera a aba terminar de carregar, até `prazoMs`. Devolve true se terminou a tempo.
function esperarCarregada(aba, prazoMs) {
  return new Promise((resolver) => {
    let encerrada = false;
    const encerrar = (pronta) => {
      if (encerrada) {
        return;
      }
      encerrada = true;
      clearTimeout(relogio);
      browser.tabs.onUpdated.removeListener(ouvir);
      resolver(pronta);
    };
    const ouvir = (id, mudanca) => {
      if (id === aba && mudanca.status === "complete") {
        encerrar(true);
      }
    };
    browser.tabs.onUpdated.addListener(ouvir);
    const relogio = setTimeout(() => encerrar(false), prazoMs);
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
