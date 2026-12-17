// Tradução da resposta do host nativo (lumen_web) para o que a extensão entrega à página.
// Carregado antes de fundo.js (background.scripts): script clássico, sem módulos ES, função global.
// O host repassa o pong do Lumen; sem Lumen aberto, responde {ok:false, erro:"lumen fechado"} e sai.

function traduzir(resposta) {
  if (resposta && resposta.tipo === "pong") {
    return { tipo: "pong" };
  }
  if (resposta && resposta.ok === false && resposta.erro === "lumen fechado") {
    return { tipo: "erro", motivo: "lumen_fechado" };
  }
  return { tipo: "erro", motivo: "resposta_invalida" };
}

// Nos testes (node --test), o módulo existe e a função é exportada; na extensão, não há `module`.
if (typeof module !== "undefined") {
  module.exports = { traduzir };
}
