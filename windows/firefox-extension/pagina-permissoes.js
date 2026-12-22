// Página de permissões da extensão do Lumen. Texto sempre com textContent.
// O Lumen deixa a lista do pedido em storage.local (`permitir`). A página mostra os sites e pede a permissão do
// Firefox só no clique do botão: o Firefox exige o gesto do usuário, então não há nenhum await antes do pedido.

const pedido = document.getElementById("pedido");
const listaSites = document.getElementById("lista-sites");
const estadoSites = document.getElementById("estado-sites");
const botaoPermitir = document.getElementById("permitir");
const botaoTestar = document.getElementById("testar");
const resultado = document.getElementById("resultado");

// As origens do pedido carregado; vazio enquanto não há pedido.
let origens = [];

function mostrarPedido(lista) {
  listaSites.replaceChildren();
  const sites = lista.todos === true ? ["Todos os sites"] : lista.dominios;
  for (const site of sites) {
    const item = document.createElement("li");
    item.textContent = site;
    listaSites.append(item);
  }
  pedido.textContent =
    lista.todos === true
      ? "O Lumen pediu acesso a todos os sites:"
      : "O Lumen pediu acesso a estes sites:";
}

async function mostrarEstadoSites() {
  if (origens.length === 0) {
    estadoSites.textContent = "";
    return;
  }
  try {
    const concedido = await browser.permissions.contains({ origins: origens });
    estadoSites.textContent = concedido
      ? "Sites permitidos"
      : "Sites não permitidos";
  } catch (_erro) {
    estadoSites.textContent = "Não foi possível ler a permissão dos sites.";
  }
}

async function carregarPedido() {
  try {
    const { pedidoPermissoes } =
      await browser.storage.local.get("pedidoPermissoes");
    if (pedidoPermissoes) {
      origens = origensDaLista(pedidoPermissoes);
      mostrarPedido(pedidoPermissoes);
    }
  } catch (_erro) {
    origens = [];
  }
  await mostrarEstadoSites();
}

// O pedido sai direto do clique, sem nenhum await antes: o Firefox exige o gesto do usuário.
botaoPermitir.addEventListener("click", () => {
  resultado.textContent = "";
  if (origens.length === 0) {
    resultado.textContent =
      "Nenhum pedido do Lumen. Clique em Permitir os sites no Lumen.";
    return;
  }
  browser.permissions
    .request({ origins: origens })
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

carregarPedido();
