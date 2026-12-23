// Fundo da extensão do Lumen (Firefox, MV3 com background.scripts).
// A porta com o host nativo é aberta ao carregar a extensão (o Lumen não consegue acordá-la, então é ela que
// puxa a conexão) e de novo em cada pedido (a página de permissões, o `ping` do Lumen). Não há timer de
// reconexão: se a porta cair, a próxima conexão acontece no próximo pedido ou no próximo carregamento.
//
// NW-A.4: o Lumen também manda pedidos pela porta, `{id, tipo, ...}`, e espera a resposta
// `{id, ok: true, ...}` ou `{id, ok: false, erro: "codigo"}`. Só as abas que o próprio Lumen abriu
// podem ser lidas ou fechadas por ele; quando a porta cai, essas abas são fechadas.
// NW-A.6: `baixar` pede o download de um link da aba com downloads.download (pasta Downloads\Lumen, sem
// perguntar, sem abrir nem mostrar o arquivo) e espera o fim; o Lumen confere o caminho depois.
// NW-A.7: cada pedido traz `dominios` (a lista) e `todos` (bool, "Todos os sites"). Antes de cada operação numa
// aba (menos `fechar`), a extensão confere o domínio do endereço e a permissão do Firefox (`conferirAcesso`).
// NW-A.8: `ping` (com id) responde `{ok, permitido}`: a permissão do Firefox cobre a lista ou "Todos os sites".
// `permitir` guarda a lista e abre a página de permissões (pagina-permissoes.html), onde o clique do dono pede a
// permissão. A lista e as origens vêm de origens.js.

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
  // NW-A.8: o estado do Hub (ping) e a abertura da página de permissões (permitir).
  "ping",
  "permitir",
]);
// Até quando esperar um download terminar. O Lumen espera 90 s; a extensão desiste antes e limpa o que ficou.
const PRAZO_DOWNLOAD_MS = 80000;
// Intervalo de conferência de bytesReceived para downloads sem Content-Length (onChanged não dispara só por bytes).
const INTERVALO_POLL_DOWNLOAD_MS = 250;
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
  agendarReconexao();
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
      await conferirAcesso(pedido, url);
      const aba = await browser.tabs.create({ url, active: false });
      abasDoLumen.add(aba.id);
      const pronta = await esperarCarregada(aba.id, PRAZO_CARREGAR_MS);
      return { ok: true, aba: aba.id, pronta };
    }
    case "url": {
      const aba = await abaConferida(pedido);
      return { ok: true, url: aba.url || "" };
    }
    case "esperar": {
      const aba = await abaConferida(pedido);
      const pronta = await esperarCarregada(aba.id, PRAZO_CARREGAR_MS);
      return { ok: true, pronta };
    }
    case "snapshot": {
      const aba = await abaConferida(pedido);
      const [resultado] = await browser.scripting.executeScript({
        target: { tabId: aba.id },
        files: ["conteudo.js"],
      });
      const texto = resultado ? resultado.result : undefined;
      if (typeof texto !== "string") {
        throw recusa("falha_snapshot");
      }
      return { ok: true, texto };
    }
    case "fechar": {
      // Sem conferência de domínio: fechar a aba que o Lumen abriu não age sobre o site.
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
    case "ping":
      return { ok: true, permitido: await sitesPermitidos(listaDe(pedido)) };
    case "permitir":
      return pedirPermissao(listaDe(pedido));
    default:
      throw recusa("tipo_desconhecido");
  }
}

// NW-A.5: uma ação na aba que o Lumen abriu. A função lumenOperar (acao.js) age sobre a referência do último
// snapshot; sem o mapa de referências no escopo da aba, ela recusa com ref_desconhecida.
async function operar(pedido) {
  const aba = await abaConferida(pedido);
  const [resultado] = await browser.scripting.executeScript({
    target: { tabId: aba.id },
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
  const aba = await abaConferida(pedido);
  const nome = nomeDoLumen(pedido.nome);
  const limite = pedido.limite;
  if (!Number.isInteger(limite) || limite <= 0) {
    throw recusa("limite_invalido");
  }
  const url = await enderecoDoLink(aba.id, pedido.ref);
  // O link também passa pela lista e pela permissão: um arquivo de outro site não é baixado.
  await conferirAcesso(pedido, url);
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
      bytes: tamanhoDoDownload(item),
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
    let pararPoll = () => {};
    const encerrar = (desfecho) => {
      if (encerrado) {
        return;
      }
      encerrado = true;
      pararRelogio();
      pararPoll();
      vigiados.delete(id);
      resolver(desfecho);
    };
    const agendarPoll = () => {
      if (encerrado) {
        return;
      }
      pararPoll = relogioDoFundo(INTERVALO_POLL_DOWNLOAD_MS, () => {
        if (!encerrado) {
          olhar();
        }
      });
    };
    const olhar = () => {
      pararPoll();
      browser.downloads.search({ id }).then(
        ([item]) => {
          const desfecho = desfechoDoDownload(item, limite);
          if (desfecho) {
            encerrar(desfecho);
          } else {
            agendarPoll();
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

function byteNaoNegativo(valor) {
  const n = Number(valor);
  return Number.isFinite(n) && n > 0 ? n : 0;
}

function tamanhoDoDownload(item) {
  if (!item || typeof item !== "object") {
    return 0;
  }
  return Math.max(
    byteNaoNegativo(item.fileSize),
    byteNaoNegativo(item.totalBytes),
    byteNaoNegativo(item.bytesReceived),
  );
}

function desfechoDoDownload(item, limite) {
  if (!item || item.error || item.state === "interrupted") {
    return "interrompido";
  }
  // O maior entre fileSize, totalBytes e bytesReceived (streams sem Content-Length vêm com -1 nos dois primeiros).
  const tamanho = tamanhoDoDownload(item);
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

// NW-A.7: a aba do Lumen, depois de conferir o endereço em que ela está agora. Quem opera nela usa o `id`.
async function abaConferida(pedido) {
  const aba = await browser.tabs.get(abaDoLumen(pedido));
  await conferirAcesso(pedido, aba.url || "");
  return aba;
}

// NW-A.7, a conferência de cada operação. (a) O endereço está na lista que o Lumen mandou (domínio igual ou
// subdomínio, a mesma regra de `na_lista` no Lumen) ou, com "Todos os sites", é um endereço público (a rede local
// continua recusada, como no Lumen). (b) O Firefox deu a permissão para essa origem: a do domínio da lista, ou
// `<all_urls>` com "Todos os sites". Falhou (a) ou (b), recusa com código curto e não opera.
async function conferirAcesso(pedido, url) {
  const host = hostDe(url);
  const lista = Array.isArray(pedido.dominios) ? pedido.dominios : [];
  let origem = null;
  if (host !== null) {
    const dominio = lista.find(
      (d) => typeof d === "string" && casaDominio(host, d),
    );
    if (dominio !== undefined) {
      origem = origemDoDominio(dominio);
    } else if (pedido.todos === true && !redeLocal(host)) {
      origem = "<all_urls>";
    }
  }
  if (origem === null) {
    throw recusa("dominio_fora_da_lista");
  }
  let concedido = false;
  try {
    concedido = await browser.permissions.contains({ origins: [origem] });
  } catch (_erro) {
    concedido = false;
  }
  if (concedido !== true) {
    throw recusa("sem_permissao");
  }
}

// NW-A.8: a lista e "Todos os sites" que o Lumen manda. Fora do formato, recusa (nada é lido nem permitido).
const MAX_LISTA = 50;
const MAX_DOMINIO = 253;

function listaDe(pedido) {
  const dominios = pedido.dominios;
  if (
    !Array.isArray(dominios) ||
    dominios.length > MAX_LISTA ||
    !dominios.every(
      (d) => typeof d === "string" && d.length > 0 && d.length <= MAX_DOMINIO,
    )
  ) {
    throw recusa("lista_invalida");
  }
  return { dominios, todos: pedido.todos === true };
}

// NW-A.8, `ping`: o Firefox dá a permissão para as origens da lista (ou `<all_urls>` com "Todos os sites")?
// Lista vazia sem "Todos os sites" não tem o que permitir, então é `false`.
async function sitesPermitidos(lista) {
  if (lista.todos !== true && lista.dominios.length === 0) {
    return false;
  }
  try {
    const concedido = await browser.permissions.contains({
      origins: origensDaLista(lista),
    });
    return concedido === true;
  } catch (_erro) {
    return false;
  }
}

// NW-A.8, `permitir`: guarda a lista para a página de permissões e a abre. O pedido de permissão do Firefox sai
// só do clique do dono nessa página (o Firefox exige o gesto do usuário; o fundo não pode pedir sozinho).
async function pedirPermissao(lista) {
  if (lista.todos !== true && lista.dominios.length === 0) {
    throw recusa("sem_sites");
  }
  await browser.storage.local.set({ pedidoPermissoes: lista });
  await browser.tabs.create({
    url: browser.runtime.getURL("pagina-permissoes.html"),
    active: true,
  });
  return { ok: true };
}

// O host de um endereço http ou https, em minúsculas, sem colchetes (IPv6) nem ponto final. Outro esquema não
// tem host para a conferência, então devolve null (e a operação é recusada).
function hostDe(url) {
  let endereco;
  try {
    endereco = new URL(url);
  } catch (_erro) {
    return null;
  }
  if (endereco.protocol !== "http:" && endereco.protocol !== "https:") {
    return null;
  }
  const host = endereco.hostname
    .toLowerCase()
    .replace(/^\[|\]$/g, "")
    .replace(/\.$/, "");
  return host === "" ? null : host;
}

// Como `na_lista` no Lumen: o host igual ao domínio, ou subdomínio dele. Endereço numérico só casa igual.
function casaDominio(host, dominio) {
  if (host === dominio) {
    return true;
  }
  return (
    !ehEnderecoNumerico(host) &&
    !ehEnderecoNumerico(dominio) &&
    host.endsWith(`.${dominio}`)
  );
}

// A mesma regra de `e_rede_local` no Lumen: localhost, nomes locais, e endereços do próprio computador, da rede
// local, de documentação, de multicast e de broadcast.
function redeLocal(host) {
  if (
    host === "localhost" ||
    /\.(localhost|local|internal|lan)$/.test(host) ||
    host.endsWith(".home.arpa")
  ) {
    return true;
  }
  const v4 = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(host);
  if (v4) {
    return ipv4Local(v4.slice(1).map(Number));
  }
  return host.includes(":") && ipv6Local(host);
}

function ipv4Local([a, b, c, d]) {
  return (
    a === 0 ||
    a === 10 ||
    a === 127 ||
    (a === 100 && b >= 64 && b <= 127) ||
    (a === 169 && b === 254) ||
    (a === 172 && b >= 16 && b <= 31) ||
    (a === 192 && b === 168) ||
    (a === 192 && b === 0 && c === 2) ||
    (a === 198 && b === 51 && c === 100) ||
    (a === 203 && b === 0 && c === 113) ||
    (a >= 224 && a <= 239) ||
    (a === 255 && b === 255 && c === 255 && d === 255)
  );
}

function ipv6Local(host) {
  const mapeado = /^::ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})$/.exec(host);
  if (mapeado) {
    const alto = Number.parseInt(mapeado[1], 16);
    const baixo = Number.parseInt(mapeado[2], 16);
    return ipv4Local([alto >> 8, alto & 255, baixo >> 8, baixo & 255]);
  }
  const primeiro = Number.parseInt(host.split(":")[0] || "0", 16);
  return (
    host === "::1" ||
    host === "::" ||
    (primeiro & 0xff00) === 0xff00 ||
    (primeiro & 0xfe00) === 0xfc00 ||
    (primeiro & 0xffc0) === 0xfe80
  );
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

// NW-A.8: a porta abre ao carregar a extensão. Sem o Lumen, o host responde "lumen fechado" e sai; a porta cai e
// um alarme tenta de novo em 1 minuto (o Lumen pode abrir depois do Firefox, ou reiniciar numa atualização).
const ALARME_RECONECTAR = "lumen-reconectar";

function tentarConectar() {
  try {
    conectar();
  } catch (_erro) {
    desconectar();
  }
}

function agendarReconexao() {
  browser.alarms.create(ALARME_RECONECTAR, { delayInMinutes: 1 });
}

browser.alarms.onAlarm.addListener((alarme) => {
  if (alarme.name === ALARME_RECONECTAR && !porta) {
    tentarConectar();
  }
});

tentarConectar();
