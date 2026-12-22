// Snapshot da página para o Lumen (NW-A.4). Roda com scripting.executeScript no mundo isolado da aba:
// o valor da última expressão é o texto devolvido. Tudo fica dentro de uma função, para que rodar o arquivo
// de novo na mesma aba não repita declarações globais.
//
// Formato: uma linha por item, como web/firefox e web/pagina.rs leem:
//   `@eN [papel] "nome" atributo="valor"` para controle (link, botão, campo, opção);
//   `[heading] "texto"` e `[text] "texto"` para o que se lê.
// Campos: o valor de um campo nunca é lido (nem de senha, nem de cartão, nem de área de texto). Só papel,
// nome (rótulo ou texto do controle) e atributos de identificação (tipo, nome, id, placeholder, autocomplete,
// href).
(() => {
  // Igual a leitura::MAX_TEXTO (o teste em Rust confere este número).
  const LIMITE = 300000;
  // Igual a pagina::MAX_ELEMENTOS.
  const MAX_ELEMENTOS = 3000;
  const MAX_NOME = 200;
  const MAX_VALOR = 300;
  const PROFUNDIDADE = 60;
  const ELEMENTO = 1;
  const TEXTO = 3;
  const IGNORADOS = new Set([
    "script",
    "style",
    "noscript",
    "template",
    "svg",
    "canvas",
    "iframe",
    "object",
    "embed",
    "head",
  ]);
  const INLINE = new Set([
    "a",
    "abbr",
    "b",
    "bdi",
    "bdo",
    "cite",
    "code",
    "data",
    "em",
    "font",
    "i",
    "kbd",
    "mark",
    "q",
    "s",
    "samp",
    "small",
    "span",
    "strong",
    "sub",
    "sup",
    "time",
    "u",
    "var",
  ]);
  const PAPEIS_ARIA = new Set([
    "button",
    "link",
    "checkbox",
    "radio",
    "tab",
    "menuitem",
    "menuitemcheckbox",
    "menuitemradio",
    "option",
    "switch",
    "textbox",
    "combobox",
  ]);
  const ATRIBUTOS = ["placeholder", "autocomplete", "name", "id", "href"];
  // Caracteres de controle e invisíveis (inclui os de direção do texto).
  const CONTROLES = /[\p{Cc}\p{Cf}]/gu;

  const linhas = [];
  const refs = [];
  let total = 0;
  let pendente = [];

  function limpar(texto, max) {
    return String(texto)
      .replace(CONTROLES, " ")
      .replace(/\s+/g, " ")
      .trim()
      .slice(0, max);
  }

  function citar(texto) {
    return `"${texto.replace(/\\/g, "\\\\").replace(/"/g, '\\"')}"`;
  }

  function valorDeAtributo(texto) {
    return citar(limpar(texto, MAX_VALOR).replace(/\[|\]/g, ""));
  }

  function emitir(linha, nivel) {
    if (total >= LIMITE) {
      return;
    }
    const texto = `${"  ".repeat(Math.min(nivel, 8))}${linha}`;
    linhas.push(texto);
    total += texto.length + 1;
  }

  // Junta o texto solto acumulado desde o último bloco e emite uma linha `[text]`.
  function descarregar(nivel) {
    if (pendente.length === 0) {
      return;
    }
    const texto = limpar(pendente.join(" "), MAX_NOME);
    pendente = [];
    if (texto) {
      emitir(`[text] ${citar(texto)}`, nivel);
    }
  }

  function oculto(no) {
    if (no.getAttribute("hidden") !== null) {
      return true;
    }
    if (no.getAttribute("aria-hidden") === "true") {
      return true;
    }
    return /display\s*:\s*none|visibility\s*:\s*hidden/i.test(
      no.getAttribute("style") || "",
    );
  }

  function papelDe(no, tag) {
    const papel = (no.getAttribute("role") || "").trim().toLowerCase();
    if (PAPEIS_ARIA.has(papel)) {
      return papel;
    }
    if (tag === "a" && no.getAttribute("href") !== null) {
      return "link";
    }
    if (tag === "button") {
      return "button";
    }
    if (tag === "input") {
      const tipo = (no.getAttribute("type") || "").toLowerCase();
      return tipo === "hidden" ? "" : "input";
    }
    if (tag === "textarea") {
      return "textarea";
    }
    if (tag === "select") {
      return "select";
    }
    return "";
  }

  // O nome de um controle. Campo e área de texto nunca leem o conteúdo (é o valor digitado).
  function nomeDe(no, tag) {
    const rotulo =
      no.getAttribute("aria-label") || no.getAttribute("title") || "";
    if (tag === "input" || tag === "textarea" || tag === "select") {
      return limpar(rotulo, MAX_NOME);
    }
    return limpar(rotulo || no.textContent, MAX_NOME);
  }

  function linhaDeControle(no, tag, papel, n) {
    const atributos = [];
    if (tag === "input" || tag === "button") {
      atributos.push(["type", (no.getAttribute("type") || "").toLowerCase()]);
    }
    for (const chave of ATRIBUTOS) {
      const valor = no.getAttribute(chave);
      if (valor) {
        atributos.push([chave, valor]);
      }
    }
    const extra = atributos
      .filter(([, valor]) => valor)
      .map(([chave, valor]) => ` ${chave}=${valorDeAtributo(valor)}`)
      .join("");
    return `@e${n} [${papel}] ${citar(nomeDe(no, tag))}${extra}`;
  }

  function percorrer(no, nivel) {
    if (total >= LIMITE || nivel > PROFUNDIDADE) {
      return;
    }
    if (no.nodeType === TEXTO) {
      pendente.push(no.nodeValue);
      return;
    }
    if (no.nodeType !== ELEMENTO) {
      return;
    }
    const tag = no.tagName.toLowerCase();
    if (IGNORADOS.has(tag) || oculto(no)) {
      return;
    }
    const papel = papelDe(no, tag);
    if (papel) {
      descarregar(nivel);
      if (refs.length < MAX_ELEMENTOS) {
        refs.push(no);
        emitir(linhaDeControle(no, tag, papel, refs.length), nivel);
      }
      return;
    }
    if (/^h[1-6]$/.test(tag)) {
      descarregar(nivel);
      emitir(`[heading] ${citar(nomeDe(no, tag))}`, nivel);
      return;
    }
    const bloco = !INLINE.has(tag);
    if (bloco) {
      descarregar(nivel);
    }
    const proximo = bloco ? nivel + 1 : nivel;
    for (const filho of Array.from(no.childNodes)) {
      percorrer(filho, proximo);
    }
    if (bloco) {
      descarregar(nivel);
    }
  }

  const raiz = document.body || document.documentElement;
  if (raiz) {
    percorrer(raiz, 0);
  }
  descarregar(0);
  // As referências ficam só até o próximo snapshot (o passo atual).
  globalThis.lumenRefs = refs;

  const cabecalho = [];
  const titulo = limpar(document.title || "", MAX_NOME);
  if (titulo) {
    cabecalho.push(`Page: ${titulo}`);
  }
  cabecalho.push(`URL: ${limpar(document.URL || "", 2000)}`);
  return cabecalho.concat(linhas).join("\n");
})();
