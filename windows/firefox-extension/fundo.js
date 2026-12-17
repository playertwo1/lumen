// Fundo da extensão do Lumen (Firefox, MV3 com background.scripts).
// A porta com o host nativo só é aberta quando alguém pede (a página de permissões
// ou, depois, o Lumen). Não há timer de reconexão: se a porta cair, a próxima
// conexão acontece no próximo pedido.

// Porta nula = desconectado; a próxima chamada de conectar() abre outra.
let porta = null;
// Respostas esperando o host (uma por pedido de ping, na ordem).
const esperando = [];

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
}

function receber(resposta) {
  const responder = esperando.shift();
  if (!responder) {
    return;
  }
  if (resposta && resposta.ok === true) {
    responder({ tipo: "pong" });
  } else {
    responder({ tipo: "erro", motivo: "resposta_invalida" });
  }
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

browser.runtime.onMessage.addListener((mensagem) => {
  if (mensagem && mensagem.tipo === "ping") {
    return pingar();
  }
  return undefined;
});
