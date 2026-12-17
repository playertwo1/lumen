// Ações na aba do Lumen (NW-A.5): atributo, valor, clicar e preencher; e o endereço de um link para o download
// (NW-A.6, `endereco`).
//
// O fundo (fundo.js) injeta `lumenOperar` na aba com scripting.executeScript({func, args}). A função age sobre a
// referência (`@eN`) do último snapshot: o conteudo.js guardou o mapa em `globalThis.lumenRefs` no escopo da
// aba. Se esse escopo não persistir entre as duas injeções (não verificado no Firefox real), a referência não
// existe e a ação recusa com `ref_desconhecida`: nunca clica em outro elemento.
//
// Regras, todas dentro da própria função (ela é serializada pelo navegador, então não usa nada de fora de si):
// - operações fixas: nada de avaliar texto como código nem de montar HTML a partir de texto;
// - campo de senha (type=password) e de cartão (autocomplete cc-* ou password) nunca é preenchido, e o valor
//   dele nunca sai (`valor` devolve null);
// - `atributo` lê só uma lista fixa de atributos (sem `value`);
// - o texto do pedido entra pelo setter nativo do campo e dispara `input` e `change`.
//
// Limite conhecido: eventos sintéticos (`isTrusted` falso) podem ser ignorados por alguns sites.
// biome-ignore lint/correctness/noUnusedVariables: usada pelo fundo.js, que a injeta com executeScript({func}).
function lumenOperar(pedido) {
  const ATRIBUTOS = [
    "type",
    "autocomplete",
    "name",
    "id",
    "placeholder",
    "href",
    "formaction",
    "aria-label",
    "role",
  ];
  const TIPOS_QUE_NAO_SAO_TEXTO = [
    "checkbox",
    "radio",
    "file",
    "hidden",
    "submit",
    "button",
    "image",
    "reset",
    "range",
    "color",
  ];

  function alvo(ref) {
    const refs = globalThis.lumenRefs;
    if (typeof ref !== "string" || !/^@e[1-9][0-9]{0,5}$/.test(ref)) {
      return null;
    }
    if (!Array.isArray(refs)) {
      return null;
    }
    return refs[Number(ref.slice(2)) - 1] || null;
  }

  function protegido(el) {
    const tipo = (el.getAttribute("type") || "").toLowerCase();
    if (tipo === "password") {
      return true;
    }
    const partes = (el.getAttribute("autocomplete") || "")
      .toLowerCase()
      .split(/\s+/);
    return partes.some((p) => p.startsWith("cc-") || p.includes("password"));
  }

  function definir(el, texto) {
    // O setter do próprio elemento: um framework que intercepta `value` (como o React) vê a troca.
    const proto = Object.getPrototypeOf(el);
    const desc = Object.getOwnPropertyDescriptor(proto, "value");
    if (desc && typeof desc.set === "function") {
      desc.set.call(el, texto);
    } else {
      el.value = texto;
    }
  }

  function disparar(el, nome) {
    el.dispatchEvent(new Event(nome, { bubbles: true }));
  }

  const el = alvo(pedido.ref);
  if (!el) {
    return { ok: false, erro: "ref_desconhecida" };
  }
  switch (pedido.tipo) {
    case "atributo": {
      if (!ATRIBUTOS.includes(pedido.nome)) {
        return { ok: false, erro: "atributo_recusado" };
      }
      return { ok: true, valor: el.getAttribute(pedido.nome) };
    }
    case "valor": {
      if (protegido(el)) {
        return { ok: true, valor: null };
      }
      return {
        ok: true,
        valor: typeof el.value === "string" ? el.value : null,
      };
    }
    case "clicar": {
      el.click();
      return { ok: true };
    }
    case "endereco": {
      // O endereço já resolvido pelo navegador (o href do link). Controle sem href devolve null.
      return {
        ok: true,
        valor: typeof el.href === "string" ? el.href : null,
      };
    }
    case "preencher": {
      if (protegido(el)) {
        return { ok: false, erro: "campo_protegido" };
      }
      const tag = (el.tagName || "").toLowerCase();
      const tipo = (el.getAttribute("type") || "").toLowerCase();
      const eCampo =
        tag === "textarea" ||
        (tag === "input" && !TIPOS_QUE_NAO_SAO_TEXTO.includes(tipo));
      if (!eCampo) {
        return { ok: false, erro: "nao_e_campo" };
      }
      if (typeof pedido.texto !== "string") {
        return { ok: false, erro: "texto_invalido" };
      }
      definir(el, pedido.texto);
      disparar(el, "input");
      disparar(el, "change");
      return { ok: true };
    }
    default:
      return { ok: false, erro: "tipo_desconhecido" };
  }
}
