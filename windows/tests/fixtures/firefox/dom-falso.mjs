// DOM mínimo e sintético para rodar firefox-extension/conteudo.js no Node (sem navegador).
// Lê só o HTML simples das fixtures: tags com atributos entre aspas, elementos que se fecham e vazios conhecidos.
// Não é um parser HTML completo; serve para os testes da extensão.

const VAZIOS = new Set(["input", "br", "img", "meta", "link", "hr"]);
const RE_TOKEN =
  /<!--[\s\S]*?-->|<!doctype[^>]*>|<\/([a-zA-Z][\w-]*)\s*>|<([a-zA-Z][\w-]*)((?:\s+[\w:-]+(?:\s*=\s*(?:"[^"]*"|'[^']*'|[^\s"'=<>`]+))?)*)\s*(\/?)>|([^<]+)/gi;
const RE_ATRIBUTO =
  /([\w:-]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+)))?/g;

class No {
  constructor(nodeType, { tagName = "", atributos = {}, nodeValue = "" } = {}) {
    this.nodeType = nodeType;
    this.tagName = tagName;
    this.atributos = atributos;
    this.nodeValue = nodeValue;
    this.childNodes = [];
  }

  adicionar(filho) {
    this.childNodes.push(filho);
  }

  getAttribute(nome) {
    return Object.hasOwn(this.atributos, nome) ? this.atributos[nome] : null;
  }

  get textContent() {
    if (this.nodeType === 3) {
      return this.nodeValue;
    }
    return this.childNodes.map((filho) => filho.textContent).join("");
  }

  // O valor digitado: o que foi definido, ou o do atributo `value` (a textarea, o próprio conteúdo).
  get value() {
    if (this.valorDefinido !== undefined) {
      return this.valorDefinido;
    }
    if (this.tagName === "TEXTAREA") {
      return this.textContent;
    }
    return this.getAttribute("value") ?? "";
  }

  set value(texto) {
    this.valorDefinido = String(texto);
  }

  // Um clique sintético: só conta (o teste confere que a ação clicou no elemento certo).
  click() {
    this.cliques = (this.cliques ?? 0) + 1;
  }

  // Guarda o tipo de cada evento disparado, na ordem.
  dispatchEvent(evento) {
    this.eventos = [...(this.eventos ?? []), evento.type];
    return true;
  }
}

function atributosDe(texto) {
  const atributos = {};
  for (const m of texto.matchAll(RE_ATRIBUTO)) {
    atributos[m[1].toLowerCase()] = m[2] ?? m[3] ?? m[4] ?? "";
  }
  return atributos;
}

function parsear(html) {
  const raiz = new No(9);
  const pilha = [raiz];
  for (const m of html.matchAll(RE_TOKEN)) {
    const topo = pilha[pilha.length - 1];
    if (m[1]) {
      const nome = m[1].toLowerCase();
      const posicao = pilha
        .map((no) => no.tagName.toLowerCase())
        .lastIndexOf(nome);
      if (posicao > 0) {
        pilha.length = posicao;
      }
    } else if (m[2]) {
      const nome = m[2].toLowerCase();
      const no = new No(1, {
        tagName: nome.toUpperCase(),
        atributos: atributosDe(m[3] || ""),
      });
      topo.adicionar(no);
      if (!m[4] && !VAZIOS.has(nome)) {
        pilha.push(no);
      }
    } else if (m[5] !== undefined) {
      topo.adicionar(new No(3, { nodeValue: m[5] }));
    }
  }
  return raiz;
}

function achar(no, tag) {
  if (no.tagName === tag) {
    return no;
  }
  for (const filho of no.childNodes) {
    const achado = achar(filho, tag);
    if (achado) {
      return achado;
    }
  }
  return null;
}

// O `document` que conteudo.js usa: título, endereço, corpo e raiz.
export function documentoFalso(html, url) {
  const raiz = parsear(html);
  return {
    title: achar(raiz, "TITLE")?.textContent ?? "",
    URL: url,
    body: achar(raiz, "BODY"),
    documentElement: achar(raiz, "HTML"),
  };
}
