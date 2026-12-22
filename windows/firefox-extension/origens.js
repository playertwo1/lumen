// Origens do Firefox para a lista de domínios que o Lumen manda (NW-A.8). Carregado antes de fundo.js
// (background.scripts) e de pagina-permissoes.js: script clássico, funções globais. A mesma regra vale para a
// conferência de cada operação (fundo.js) e para o pedido de permissão (a página), então não divergem.

function ehEnderecoNumerico(texto) {
  return texto.includes(":") || /^\d{1,3}(\.\d{1,3}){3}$/.test(texto);
}

// A origem que o Firefox confere para um domínio da lista: o site e os subdomínios (`*://*.dominio/*`), ou só o
// endereço numérico ou localhost.
function origemDoDominio(dominio) {
  if (dominio.includes(":")) {
    return `*://[${dominio}]/*`;
  }
  if (ehEnderecoNumerico(dominio)) {
    return `*://${dominio}/*`;
  }
  if (dominio === "localhost") {
    return "*://localhost/*";
  }
  return `*://*.${dominio}/*`;
}

// As origens que a permissão precisa: "Todos os sites" pede `<all_urls>`; senão, uma por domínio da lista.
function origensDaLista(lista) {
  if (lista.todos === true) {
    return ["<all_urls>"];
  }
  return lista.dominios.map(origemDoDominio);
}

// Nos testes (node --test), o módulo existe e as funções são exportadas; na extensão, não há `module`.
if (typeof module !== "undefined") {
  module.exports = { origemDoDominio, origensDaLista };
}
