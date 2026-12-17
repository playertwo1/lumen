// Página de permissões da extensão do Lumen. Texto sempre com textContent.

const TODOS_OS_SITES = { origins: ["<all_urls>"] };

const estadoSites = document.getElementById("estado-sites");
const botaoPermitir = document.getElementById("permitir");
const botaoTestar = document.getElementById("testar");
const resultado = document.getElementById("resultado");

async function mostrarEstadoSites() {
  try {
    const concedido = await browser.permissions.contains(TODOS_OS_SITES);
    estadoSites.textContent = concedido
      ? "Sites permitidos"
      : "Sites não permitidos";
  } catch (_erro) {
    estadoSites.textContent = "Não foi possível ler a permissão dos sites.";
  }
}

// O pedido sai direto do clique, sem nenhum await antes: o Firefox exige o gesto do usuário.
botaoPermitir.addEventListener("click", () => {
  resultado.textContent = "";
  const pedido = browser.permissions.request(TODOS_OS_SITES);
  pedido
    .then(() => mostrarEstadoSites())
    .catch(() => {
      resultado.textContent = "Não foi possível pedir a permissão agora.";
    });
});

botaoTestar.addEventListener("click", async () => {
  resultado.textContent = "Testando a conexão…";
  let resposta = null;
  try {
    resposta = await browser.runtime.sendMessage({ tipo: "ping" });
  } catch (_erro) {
    resposta = null;
  }
  resultado.textContent =
    resposta && resposta.tipo === "pong"
      ? "Conectado ao Lumen"
      : "Lumen fechado";
});

mostrarEstadoSites();
