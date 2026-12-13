// Código de verificação (2FA) dentro de um aviso, mensagem ou prévia de e-mail: a parte pura.
//
// Portado de VerificationCode.cs e NoticeCodes.cs do BrimDeck (Apache-2.0; src/BrimDeck.Core/Notices/),
// que por sua vez toma a pontuação de otp.rs do xiaotang-daozai (MIT), que vem do pulse-mail. As duas licenças
// são mantidas: Apache-2.0 (BrimDeck) e MIT (otp.rs). Mudanças: em TypeScript, sem mascarar o texto (aqui só se
// acha o código para o botão "Copiar código"), com palavras-chave em português (código, senha, verificação)
// e valores em R$ tratados como dinheiro.
//
// Um número só é código quando uma palavra-chave ("código", "code", "验证码"...) está perto dele e nada diz que é
// valor, telefone, pedido, data, hora ou link. O limiar é mantido: na dúvida, o número fica quieto em vez de
// ser oferecido. Nada daqui escreve, registra ou guarda um código; copiar só acontece no clique do dono.

/** A pontuação mínima para um número valer como código. */
export const LIMIAR = 65;
const MAX_TITULO = 512;
const MAX_CORPO = 4000;

export interface CodigoAchado {
  /** O código como foi escrito (largura total já normalizada). */
  code: string;
  inTitle: boolean;
  start: number;
  length: number;
  score: number;
}

const rx = (src: string, flags = "i") => new RegExp(src, flags);

const STRONG_SRC =
  "[验驗][证證][码碼]|校[验驗][码碼]|[确確][认認][码碼]|[动動][态態](?:密)?[码碼]|安全[码碼]|登[录錄入][码碼]|激活[码碼]|随机码|隨機碼|" +
  "[认認][证證][码碼]|[识識]别[码碼]|識別碼|授[权權][码碼]|交易[码碼]|" +
  "一次性(?:密[码碼]|口令)|(?:短信|[动動][态態])口令|(?:安全|[账帳][户戶]|[验驗][证證]|登[录錄]|id)\\s*代[码碼]|otp\\s*密[码碼]|" +
  "\\botp\\b|\\bpins?(?:\\s+code)?\\b|one[-\\s]?time\\s+(?:code|password|passcode)|captcha|verify\\s*code|" +
  "verification\\s+code|security\\s+code|auth(?:entication)?\\s+code|(?:confirmation|log[-\\s]?in|sign[-\\s]?in|access|2fa|mfa)\\s+code|" +
  "passcode|\\bcodes?\\b|認証コード|確認コード|ワンタイムパス(?:コード|ワード)|パスコード|パスワード|(?:認証|確認|暗証)番号|인증\\s*(?:번호|코드)|" +
  "(?:bestätigungs|sicherheits|verifizierungs|aktivierungs|anmelde|einmal)code|einmalkennwort|c[oó]digo|codice|код|пароль|doğrulama\\s+kodu|" +
  "\\bkod[a-ząćęłńóśźżu]*(?![a-ząćęłńóśźżu0-9_])|koodi|contraseña|\\bclave\\b|\\b[sş][iı]fre|\\bparol[ia]?\\b|\\bhas[łl]o\\b|\\bsenha\\b";
const STRONG = rx(STRONG_SRC);
const STRONG_G = () => rx(STRONG_SRC, "gi");

// "code" que nomeia outra coisa: promoção, encomenda, CEP, erro. Vira enchimento antes de qualquer leitura.
const NOT_CODE = rx(
  "\\b(?:purchase|promo(?:tion(?:al)?)?|coupon|discount|voucher|gift|invite|invitation|referral|reference|ref|zip|postal|post|area|country|" +
    "error|status|tracking|order|booking(?:\\s+confirmation)?|reservation|product|source|qr|bar|redemption|redeem|tax|swift|bank)\\s*codes?\\b|" +
    "邀请码|邀請碼|优惠码|優惠碼|兑换码|兌換碼|推荐码|推薦碼|取件码|取件碼|取餐码|取餐碼|提货码|提貨碼|券码|券碼|源代码|源代碼|错误码|錯誤碼|邮政编码|郵政編碼|" +
    "c[oó]digo\\s+(?:de\\s+)?(?:barras|rastreio|rastreamento|pedido|cupom|desconto|postal|promocional|do\\s+pedido|de\\s+erro)",
  "gi",
);

// A forma presa à origem da última linha de um SMS, "@exemplo.com #123456": o código é claro.
const ORIGIN_BOUND = rx(
  "(?:^|\\s)@[a-z0-9-]+(?:\\.[a-z0-9-]+)+ #([a-z0-9]{3,12})",
);

const BOUND_BEFORE = rx(
  "^\\s*(?:[（(][^()（）\\n]{0,12}[)）])?\\s*(?:(?:for\\s+[^\\s,，。]{1,40}(?:\\s+[^\\s,，。]{1,20}){0,2}\\s+)?(?:is|are|was|ist|lautet|es|est|è|é)\\b|=|是|为|為|如下|は)?\\s*[:：]?\\s*[\"'“‘「『\\[【(（<]?\\s*$",
);
const BOUND_AFTER = rx(
  "^[\"'”’」』\\]】)）>]?\\s*(?:(?:[（(—–-]|(?:is|ist|est|es|è)\\b|是|为|為|即)[^,，。.;；!！?？\\n]{0,24}|[一-鿿]{1,6})?\\n?$",
);
const LONE_NUMBER = rx("(?:^|[^a-z0-9])[0-9]+(?:[^a-z0-9]|$)");
const VERB_BEFORE = rx(
  "(?:\\buse|\\benter|\\btype|\\binput|\\busar|\\binforme|\\bdigite|输入|填写|填入)\\s*[:：]?\\s*[\"'“‘「]?\\s*$",
);
const SENDER_TITLE = rx("^[\\s+()（）-]*[0-9][0-9\\s+()（）-]*$");

const CONTEXT_G = rx(
  "[验驗][证證]|[认認][证證]|核[验驗]|登[录錄陆陸入]|密[码碼]|" +
    "\\bverif(?:y|ied|ication)\\b|\\bauthenticat(?:e|ion)\\b|\\bvalidat(?:e|ion)\\b|\\blog[-\\s]?in\\b|\\bsign[-\\s]?in\\b|\\bpass(?:word|code)\\b|\\bpasswort\\b|" +
    "\\b2fa\\b|\\b(?:two|2)[-\\s]?factor\\b|\\bone[-\\s]?time\\b|verifica[çc][ãa]o|autentica[çc][ãa]o|\\bconfirma[çc][ãa]o\\b|\\bverificar\\b|\\bconfirmar\\b",
  "gi",
);
const SENTENCE_ENDS = ["。", ".", "!", "！", "?", "？"];

const WARNING = rx(
  "[请請切][勿務](?:将|將|把)?.{0,8}?(?:泄露|洩露|透露|告知|告诉|告訴|转发|轉發|分享|提供给|提供給)|不要(?:将|將|把)?.{0,10}?(?:泄露|洩露|透露|告知|告诉|告訴|转发|轉發|分享)|" +
    "\\b(?:do\\s+not|don'?t|never|not)\\s+share\\b|\\bkeep\\s+(?:it|this)\\s+(?:secret|private|confidential)\\b|" +
    "\\bn[ãa]o\\s+(?:compartilhe|divulgue|informe|passe)\\b|\\bnunca\\s+(?:compartilhe|divulgue|informe)\\b",
);

const CONTACT = rx(
  "(?:\\b(?:text|sms|call|dial|reply|fax|ligue|ligar|responda|envie)\\b|发送|發送|回复|回覆|编辑短信|拨打|撥打|致电|致電)(?<gap>[^\\d\\n]{0,16})$|(?:\\bfrom|来自|來自)\\s*[:：]?\\s*$",
);

const WEAK = rx(
  "登[录錄入陆陸]|[验驗][证證]|校[验驗]|身份|[确確][认認]|安全|" +
    "sign[-\\s]?in|log[-\\s]?in|verify|verification|confirm|authenticate|authori[sz]e|approve|password|passwort|captcha|verifica[çc][ãa]o|confirma[çc][ãa]o|autoriz|\\bentrar\\b|\\bacessar\\b|\\bvalidar\\b|\\bverificar\\b",
);

const CANDIDATE_SRC =
  "(?:[A-Za-z]{1,3}-)?(?:[0-9]{3,4}[- ][0-9]{3,4}|[0-9]{4}-[0-9]{4}|[0-9]{2}[- ][0-9]{2}[- ][0-9]{2}|[0-9](?: [0-9]){3,7}|[A-Za-z0-9]{3,4}-[A-Za-z0-9]{3,4}|[0-9]{4,8}|[A-Za-z0-9]{4,8})";

const LABEL_WORDS = [
  "account id",
  "account number",
  "account no",
  "user id",
  "uid",
  "member",
  "room",
  "booking",
  "reservation",
  "reference",
  "ref",
  "call",
  "dial",
  "fax",
  "zip",
  "账号",
  "帐号",
  "賬號",
  "帳號",
  "账户号",
  "卡号",
  "卡號",
  "工号",
  "工號",
  "学号",
  "學號",
  "会员",
  "會員",
  "房间",
  "房間",
  "群号",
  "群號",
  "致电",
  "致電",
  "拨打",
  "撥打",
  "热线",
  "熱線",
  "客服",
  "conta",
  "agência",
  "agencia",
  "cpf",
  "cnpj",
  "telefone",
  "celular",
];
const CLOCK = rx("[0-9]{1,2}:[0-9]{2}");
const ORDER_WORDS = [
  "订单",
  "单号",
  "快递",
  "运单",
  "物流",
  "包裹",
  "编号",
  "序号",
  "发票",
  "金额",
  "合计",
  "实付",
  "应付",
  "电话",
  "手机号",
  "会议号",
  "会议",
  "卡尾号",
  "尾号",
  "邮编",
  "sku",
  "訂單",
  "單號",
  "快遞",
  "運單",
  "編號",
  "序號",
  "發票",
  "金額",
  "合計",
  "實付",
  "應付",
  "電話",
  "手機號",
  "會議",
  "尾號",
  "郵編",
  "order",
  "track",
  "invoice",
  "amount",
  "phone",
  "meeting",
  "card ending",
  "pedido",
  "rastreio",
  "fatura",
  "boleto",
  "protocolo",
  "nota fiscal",
  "cartão final",
  "final do cartão",
];
const MONEY_WORDS = [
  "¥",
  "￥",
  "$",
  "€",
  "元",
  "价格",
  "金额",
  "合计",
  "实付",
  "应付",
  "價格",
  "金額",
  "合計",
  "實付",
  "應付",
  "r$",
  "reais",
];
const PROMO_WORDS = [
  "优惠",
  "折扣",
  "促销",
  "满减",
  "券",
  "红包",
  "coupon",
  "promo",
  "discount",
  "sale",
  "優惠",
  "促銷",
  "滿減",
  "紅包",
  "cupom",
  "desconto",
  "promoção",
  "promocao",
];
const EXPIRE_WORDS = [
  "有效",
  "过期",
  "失效",
  "expire",
  "valid",
  "minutes",
  "分钟",
  "小时内",
  "過期",
  "分鐘",
  "小時內",
  "expira",
  "válido",
  "valido",
  "minutos",
];
const IS_WORDS = [
  "验证码是",
  "验证码为",
  "校验码是",
  "驗證碼是",
  "驗證碼為",
  "校驗碼是",
  "code is",
  "code:",
  "código é",
  "codigo e",
  "código:",
];
const QUOTES = ['"', "'", "“", "”", "‘", "’", "「", "」", "`"];

const PROSE = new Set([
  "please",
  "verify",
  "confirm",
  "code",
  "your",
  "this",
  "that",
  "enter",
  "click",
  "continue",
  "account",
  "email",
  "password",
  "security",
  "valid",
  "invalid",
  "expired",
  "expires",
  "expire",
  "required",
  "secret",
  "secure",
  "private",
  "unique",
  "ready",
  "active",
  "inactive",
  "pending",
  "sent",
  "received",
  "request",
  "requested",
  "welcome",
  "thanks",
  "thank",
  "regards",
  "dear",
  "hello",
  "team",
  "support",
  "help",
  "here",
  "open",
  "login",
  "signin",
  "sign",
  "will",
  "soon",
  "sample",
  "example",
  "test",
  "token",
  "success",
  "failure",
  "correct",
  "check",
  "located",
  "below",
  "above",
  "copy",
  "paste",
  "next",
  "back",
  "cancel",
  "close",
  "submit",
  "resend",
  "retry",
  "start",
  "finish",
  "send",
  "reset",
  "refresh",
  "change",
  "update",
  "updated",
  "enabled",
  "disabled",
  "complete",
  "only",
  "none",
  "normal",
  "unknown",
  "missing",
  "allowed",
  "denied",
  "blocked",
  "google",
  "github",
  "openai",
  "apple",
  "amazon",
  "codigo",
  "senha",
  "valido",
  "seu",
  "sua",
  "para",
  "uso",
  "use",
  "nao",
]);

const ASK = rx(
  "please\\s+(?:verify|confirm|enter|use)|(?:verify|confirm)\\s+(?:your|the|this)|to\\s+(?:verify|confirm|sign\\s+in|log\\s+in|continue)|" +
    "请(?:验证|驗證|确认|確認|输入|輸入|填写|使用)|[验驗][证證](?:您|你)的|[确確][认認](?:您|你)的|" +
    "(?:use|usar|digite|informe)\\s+(?:o|este|esse|seu)?\\s*c[oó]digo|para\\s+(?:verificar|confirmar|\bentrar\b|continuar)",
);
const CLOSE_LABEL = rx(
  "^\\s*(?:id|no\\.?|号|號)?\\s*(?:is|是|为|為|:|：|#|=)?\\s*[:：#]?\\s*$",
);
const LOWER_RUN = /[a-z]{3}/;
const PREFIXED = /^[A-Z]{1,3}-[0-9]{4,8}$/;
const CLAUSE_ENDS = ["，", ",", "。", "；", ";", "！", "!", "\n"];

// ── Pequenos auxiliares (texto) ──────────────────────────────────────────────

const asciiDigit = (c: string) => c >= "0" && c <= "9";
const asciiLetter = (c: string) =>
  (c >= "a" && c <= "z") || (c >= "A" && c <= "Z");
const asciiAlnum = (c: string) => asciiDigit(c) || asciiLetter(c);
const asciiUpper = (c: string) => c >= "A" && c <= "Z";
const isWhiteSpace = (c: string) => /\s/.test(c);

function before(text: string, at: number, n: number): string {
  const from = Math.max(0, at - n);
  return text.substring(from, at);
}
function after(text: string, at: number, n: number): string {
  return text.substring(at, Math.min(at + n, text.length));
}
function around(text: string, start: number, end: number, n: number): string {
  return before(text, start, n) + after(text, end, n);
}
function tail(text: string, at: number, n: number): string {
  const a = after(text, at, n);
  let stop = -1;
  for (const c of CLAUSE_ENDS) {
    const i = a.indexOf(c);
    if (i >= 0 && (stop < 0 || i < stop)) stop = i;
  }
  return stop < 0 ? a : a.substring(0, stop);
}
function near(text: string, start: number, end: number, n: number): string {
  return before(text, start, n) + tail(text, end, n);
}
function has(window: string, words: readonly string[]): boolean {
  const low = window.toLowerCase();
  return words.some((w) => low.includes(w.toLowerCase()));
}
function trimChars(text: string, chars: readonly string[]): string {
  let a = 0;
  let b = text.length;
  while (a < b && chars.includes(text[a])) a++;
  while (b > a && chars.includes(text[b - 1])) b--;
  return text.substring(a, b);
}

/** Largura total vira comum, os de largura zero somem e o espaço ideográfico vira espaço; `map[i]` é onde o caractere i do resultado está no que entrou. */
export function normalizar(text: string): { result: string; map: number[] } {
  let result = "";
  const map: number[] = [];
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (c === "​" || c === "‌" || c === "‍" || c === "﻿" || c === "⁠") continue;
    const code = c.charCodeAt(0);
    result +=
      c === "　"
        ? " "
        : code >= 0xff01 && code <= 0xff5e
          ? String.fromCharCode(code - 0xfee0)
          : c;
    map.push(i);
  }
  return { result, map };
}

function blank(text: string): string {
  NOT_CODE.lastIndex = 0;
  if (!NOT_CODE.test(text)) return text;
  const chars = [...text];
  // Os índices de `[...text]` e do texto diferem só com pares substitutos, que não entram aqui.
  NOT_CODE.lastIndex = 0;
  for (const m of text.matchAll(NOT_CODE)) {
    const idx = m.index ?? 0;
    for (let i = idx; i < idx + m[0].length; i++) chars[i] = "·";
  }
  return chars.join("");
}

function tokenEnd(c: string): boolean {
  return isWhiteSpace(c) || c >= "⺀" || ",;()[]<>\"'".includes(c);
}

function inNumber(hay: string, start: number, end: number): boolean {
  if (end + 1 < hay.length && hay[end] === "." && asciiDigit(hay[end + 1]))
    return true;
  if (start > 1 && hay[start - 1] === "." && asciiDigit(hay[start - 2]))
    return true;
  const thousands = (at: number) =>
    at + 3 <= hay.length &&
    /^[0-9]{3}$/.test(hay.substring(at, at + 3)) &&
    (at + 3 === hay.length || !asciiDigit(hay[at + 3]));
  if (end < hay.length && hay[end] === "," && thousands(end + 1)) return true;
  if (
    start > 1 &&
    hay[start - 1] === "," &&
    asciiDigit(hay[start - 2]) &&
    end - start === 3
  )
    return true;
  return false;
}

function inPhone(
  hay: string,
  start: number,
  end: number,
  text: string,
): boolean {
  if (text.includes(" ") || text.includes("-")) {
    if (
      end + 1 < hay.length &&
      (hay[end] === " " || hay[end] === "-") &&
      asciiDigit(hay[end + 1])
    )
      return true;
    if (
      start > 1 &&
      (hay[start - 1] === " " || hay[start - 1] === "-") &&
      asciiDigit(hay[start - 2])
    )
      return true;
  }
  let at = start - 1;
  while (
    at >= 0 &&
    start - at <= 6 &&
    (asciiDigit(hay[at]) || " -()".includes(hay[at]))
  )
    at--;
  return at >= 0 && hay[at] === "+";
}

function labelledBefore(
  hay: string,
  start: number,
  words: readonly string[],
  close = false,
): boolean {
  const window = before(hay, start, 20);
  const low = window.toLowerCase();
  let last = -1;
  let length = 0;
  for (const word of words) {
    const at = low.lastIndexOf(word.toLowerCase());
    if (at > last) {
      last = at;
      length = word.length;
    }
  }
  if (last < 0) return false;
  if (
    asciiLetter(window[last]) &&
    ((last > 0 && asciiLetter(window[last - 1])) ||
      (last + length < window.length && asciiLetter(window[last + length])))
  ) {
    return false;
  }
  const between = window.substring(last + length);
  if (close) return CLOSE_LABEL.test(between);
  return !/[0-9]/.test(between);
}

function boundToKeyword(hay: string, start: number, end: number): boolean {
  const b = before(hay, start, 48);
  for (const m of b.matchAll(STRONG_G())) {
    const idx = m.index ?? 0;
    if (BOUND_BEFORE.test(b.substring(idx + m[0].length))) return true;
  }
  const a = after(hay, end, 48);
  for (const m of a.matchAll(STRONG_G())) {
    const gap = a.substring(0, m.index ?? 0);
    if (BOUND_AFTER.test(gap) && !LONE_NUMBER.test(gap)) return true;
  }
  return false;
}

function contextNear(hay: string, start: number, end: number): boolean {
  const b = before(hay, start, 50);
  let last: RegExpMatchArray | null = null;
  for (const m of b.matchAll(new RegExp(CONTEXT_G.source, "gi"))) last = m;
  if (last) {
    const rest = b.substring((last.index ?? 0) + last[0].length);
    let ends = 0;
    for (const c of rest) if (SENTENCE_ENDS.includes(c)) ends++;
    if (ends <= 1) return true;
  }
  const a = after(hay, end, 50);
  const first = new RegExp(CONTEXT_G.source, "i").exec(a);
  if (!first) return false;
  return ![...a.substring(0, first.index)].some((c) =>
    SENTENCE_ENDS.includes(c),
  );
}

function alphabeticCodeAt(
  hay: string,
  start: number,
  end: number,
  text: string,
): boolean {
  const core = text.replaceAll("-", "").replaceAll(" ", "");
  if (
    core.length < 4 ||
    core.length > 8 ||
    ![...core].every(asciiLetter) ||
    PROSE.has(core.toLowerCase())
  )
    return false;
  const prefix = before(hay, start, 64);
  let label: RegExpMatchArray | null = null;
  for (const m of prefix.matchAll(STRONG_G())) {
    if (m[0].toLowerCase() === "code") continue;
    const idx = m.index ?? 0;
    if (idx > 0 && asciiAlnum(prefix[idx - 1])) continue;
    const aft = idx + m[0].length;
    if (aft < prefix.length && asciiAlnum(prefix[aft])) continue;
    label = m;
  }
  if (!label) return false;
  const rawGap = prefix.substring((label.index ?? 0) + label[0].length);
  const gap = trimChars(trimChars(rawGap.trim(), QUOTES).trim(), [
    ":",
    "：",
    "=",
  ])
    .trim()
    .toLowerCase();
  if (!["", "is", "为", "為", "是", "é"].includes(gap)) return false;
  const tl = hay
    .substring(end)
    .replace(/^["'“”‘’「」`]+/, "")
    .replace(/^[ \t]+/, "");
  if (tl.length > 0 && "@/\\_-".includes(tl[0])) return false;
  if (tl.length > 1 && tl[0] === "." && asciiAlnum(tl[1])) return false;
  const terminal = tl.length === 0 || "\r\n.,，。;；!！)）".includes(tl[0]);
  if (!terminal) return false;
  const lineStart = start === 0 ? 0 : hay.lastIndexOf("\n", start - 1) + 1;
  let lineEnd = hay.indexOf("\n", end);
  if (lineEnd < 0) lineEnd = hay.length;
  const ownLine =
    trimChars(hay.substring(lineStart, lineEnd).trim(), QUOTES) === text;
  if (rawGap.includes("\n")) {
    if (!ownLine) return false;
  } else if (
    ![...rawGap].some((c) => c === ":" || c === "：" || c === "=") &&
    !(gap !== "" && [...core].filter(asciiUpper).length >= 2)
  ) {
    return false;
  }
  return (
    !has(near(hay, start, end, 6), MONEY_WORDS) &&
    !has(before(hay, start, 20), ORDER_WORDS) &&
    !has(tail(hay, end, 8), ORDER_WORDS) &&
    !has(around(hay, start, end, 40), PROMO_WORDS)
  );
}

/** A pontuação de um número e se algo além da forma aponta para um código; `null` quando não pode ser um. */
function scoreAt(
  hay: string,
  start: number,
  end: number,
  text: string,
  subjectEnd: number,
): { score: number; strong: boolean } | null {
  const core = [...text].filter((c) => asciiAlnum(c)).join("");
  const digits = [...core].filter(asciiDigit).length;
  const letters = [...core].filter(asciiLetter).length;
  if (digits === 0) return null;
  const mixed = letters > 0;
  const separated = text.includes("-") || text.includes(" ");
  const length = core.length;
  let score: number;
  if (mixed) {
    if (length < 5) return null;
    score = length === 6 ? 20 : separated ? 22 : 14;
  } else {
    switch (length) {
      case 6:
        score = separated ? 28 : 30;
        break;
      case 7:
      case 8:
        score = separated ? 22 : 18;
        break;
      case 5:
        score = 20;
        break;
      case 4:
        score = 16;
        break;
      default:
        return null;
    }
  }

  const b40 = before(hay, start, 40);
  const b250 = before(hay, start, 250);
  const b60 = before(hay, start, 60);
  const a40 = after(hay, end, 40);

  // Descartado de cara: link, endereço, data, hora, valor, telefone ou número de pedido.
  let left = start;
  while (left > 0 && !tokenEnd(hay[left - 1])) left--;
  let right = end;
  while (right < hay.length && !tokenEnd(hay[right])) right++;
  const token = hay.substring(left, right).toLowerCase();
  if (
    token.includes("http") ||
    token.includes("www.") ||
    token.includes("/") ||
    token.includes("@")
  )
    return null;
  const nearText = near(hay, start, end, 6);
  if (
    has(nearText, ["年", "月", "日", "有效期至"]) ||
    CLOCK.test(nearText) ||
    CLOCK.test(before(hay, start, 8))
  )
    return null;
  if (has(nearText, MONEY_WORDS)) return null;
  if (
    labelledBefore(hay, start, ORDER_WORDS) ||
    labelledBefore(hay, start, LABEL_WORDS, true) ||
    has(tail(hay, end, 8), ORDER_WORDS)
  )
    return null;
  const contact = CONTACT.exec(before(hay, start, 24));
  if (contact && !STRONG.test(contact.groups?.gap ?? "")) return null;
  if (length === 4 && !mixed) {
    const year = Number(core);
    if (year >= 1900 && year <= 2100) return null;
  }
  if (mixed && LOWER_RUN.test(core)) return null;
  if (has(before(hay, start, 20), PROMO_WORDS)) return null;

  const strongBefore = STRONG.test(b40);
  const context = contextNear(hay, start, end);
  if (strongBefore || context) score += 40;
  else if (STRONG.test(b250)) score += 22;
  else if (WEAK.test(b60) || WEAK.test(a40)) score += 15;
  const strongAfter = STRONG.test(a40);
  if (strongAfter) score += 28;
  const warned = WARNING.test(around(hay, start, end, 120));
  if (warned) score += 20;
  let bound = boundToKeyword(hay, start, end);
  if (bound) score += 40;
  else if (
    VERB_BEFORE.test(before(hay, start, 12)) &&
    (STRONG.test(around(hay, start, end, 60)) ||
      WEAK.test(around(hay, start, end, 60)))
  ) {
    score += 40;
    bound = true;
  }
  const prefixed = PREFIXED.test(text);
  if (prefixed) score += 30;

  const lineStart = start === 0 ? 0 : hay.lastIndexOf("\n", start - 1) + 1;
  let lineEnd = hay.indexOf("\n", start);
  if (lineEnd < 0) lineEnd = hay.length;
  const line = trimChars(
    trimChars(hay.substring(lineStart, lineEnd).trim(), [
      "。",
      "，",
      ",",
      ".",
      "！",
      "!",
      "、",
      ";",
      "；",
    ]).trim(),
    ["[", "]", "【", "】", "「", "」", "(", ")", "（", "）"],
  ).trim();
  const ownLine = line === text;
  const colon = hay.substring(0, start).trimEnd().endsWith(":");
  const inSubject = start < subjectEnd;
  if (mixed && !(ownLine || colon || inSubject || bound || prefixed))
    return null;
  if (ownLine) score += 15;
  if (
    ownLine &&
    (warned ||
      STRONG.test(around(hay, start, end, 120)) ||
      ASK.test(around(hay, start, end, 120)))
  )
    score += 20;
  if (colon) score += 10;
  if (inSubject) score += 15;
  if (has(b40, IS_WORDS)) score += 5;
  if (has(a40, EXPIRE_WORDS) || has(b60, EXPIRE_WORDS)) score += 5;
  if (has(around(hay, start, end, 40), PROMO_WORDS)) score -= 30;
  return {
    score,
    strong:
      strongBefore ||
      strongAfter ||
      context ||
      warned ||
      inSubject ||
      ownLine ||
      colon ||
      bound ||
      prefixed,
  };
}

function hit(
  text: string,
  score: number,
  start: number,
  end: number,
  subjectLength: number,
  subjectMap: number[],
  bodyMap: number[],
): CodigoAchado {
  if (start < subjectLength) {
    return {
      code: text,
      inTitle: true,
      start: subjectMap[start],
      length: subjectMap[end - 1] + 1 - subjectMap[start],
      score,
    };
  }
  const from = start - subjectLength - 1;
  const to = end - subjectLength - 1;
  return {
    code: text,
    inTitle: false,
    start: bodyMap[from],
    length: bodyMap[to - 1] + 1 - bodyMap[from],
    score,
  };
}

function buscar(titulo: string, corpo: string): CodigoAchado | null {
  if (titulo.length > MAX_TITULO) titulo = titulo.substring(0, MAX_TITULO);
  if (corpo.length > MAX_CORPO) corpo = corpo.substring(0, MAX_CORPO);
  const nt = normalizar(titulo);
  const nb = normalizar(corpo);
  const sender = SENDER_TITLE.test(nt.result);
  const subject = blank(nt.result);
  const rest = blank(nb.result);
  const hay = subject + "\n" + rest;
  const subjectEnd = subject.length + 1;

  const origin = ORIGIN_BOUND.exec(rest);
  if (origin) {
    const group = origin[1];
    const groupIndex = origin.index + origin[0].length - group.length;
    const at = subjectEnd + groupIndex;
    return hit(
      group,
      LIMIAR,
      at,
      at + group.length,
      subject.length,
      nt.map,
      nb.map,
    );
  }

  let best: {
    score: number;
    position: number;
    inSubject: boolean;
    text: string;
    start: number;
    end: number;
  } | null = null;
  let alphabetic: string | null = null;
  let alphabeticStart = 0;
  let alphabeticEnd = 0;
  let ambiguous = false;
  for (const match of hay.matchAll(new RegExp(CANDIDATE_SRC, "gi"))) {
    const start = match.index ?? 0;
    const end = start + match[0].length;
    if (sender && start < subjectEnd) continue;
    if (
      (start > 0 && asciiAlnum(hay[start - 1])) ||
      (end < hay.length && asciiAlnum(hay[end]))
    )
      continue;
    if (
      (start > 0 && (hay[start - 1] === "-" || hay[start - 1] === "_")) ||
      (end < hay.length && (hay[end] === "-" || hay[end] === "_"))
    )
      continue;
    if (inNumber(hay, start, end)) continue;
    const text = match[0];
    if (inPhone(hay, start, end, text)) continue;
    const dash = text.indexOf("-");
    if (
      dash > 0 &&
      [...text.substring(0, dash)].every(asciiLetter) &&
      [...text.substring(dash + 1)].every(asciiDigit) &&
      ![...text.substring(0, dash)].every(asciiUpper)
    )
      continue;
    if ([...text].every((c) => asciiLetter(c) || c === "-" || c === " ")) {
      if (alphabeticCodeAt(hay, start, end, text)) {
        if (alphabetic !== null) ambiguous = ambiguous || alphabetic !== text;
        else {
          alphabetic = text;
          alphabeticStart = start;
          alphabeticEnd = end;
        }
      }
      continue;
    }
    const scored = scoreAt(hay, start, end, text, sender ? 0 : subjectEnd);
    if (!scored?.strong) continue;
    const inSubject = start < subjectEnd;
    const better =
      best === null ||
      scored.score > best.score ||
      (scored.score === best.score && inSubject && !best.inSubject) ||
      (scored.score === best.score &&
        inSubject === best.inSubject &&
        start < best.position);
    if (better)
      best = {
        score: scored.score,
        position: start,
        inSubject,
        text,
        start,
        end,
      };
  }
  if (best && best.score >= LIMIAR)
    return hit(
      best.text,
      best.score,
      best.start,
      best.end,
      subject.length,
      nt.map,
      nb.map,
    );
  if (alphabetic !== null && !ambiguous)
    return hit(
      alphabetic,
      LIMIAR,
      alphabeticStart,
      alphabeticEnd,
      subject.length,
      nt.map,
      nb.map,
    );
  return null;
}

/** O primeiro (melhor) código no título e no corpo de um aviso, ou `null`. Determinístico; o texto é cortado ao que um aviso comporta antes de ler. */
export function acharCodigo(
  titulo: string | null | undefined,
  corpo: string | null | undefined,
): CodigoAchado | null {
  try {
    return buscar(titulo ?? "", corpo ?? "");
  } catch {
    return null;
  }
}

/**
 * O que o clique em "Copiar código" põe na área de transferência: dígitos agrupados com espaço ou hífen
 * ("123 456") vão juntos, e o prefixo de letras antes de dígitos ("G-583920") fica de fora, pois o campo que
 * pede o código já o imprime; um código com letras mantém o hífen ("K7Q2-9XMP").
 */
export function textoParaCopiar(achado: Pick<CodigoAchado, "code">): string {
  let code = achado.code;
  const dash = code.indexOf("-");
  if (
    dash > 0 &&
    dash <= 3 &&
    [...code.substring(0, dash)].every(asciiUpper) &&
    [...code.substring(dash + 1)].every(asciiDigit)
  ) {
    code = code.substring(dash + 1);
  }
  return /^[0-9 -]+$/.test(code) ? code.replace(/[^0-9]/g, "") : code;
}

/** Atalho para as telas: o texto a copiar de um aviso, ou `null` sem código. */
export function codigoDoTexto(
  titulo: string | null | undefined,
  corpo: string | null | undefined,
): string | null {
  const achado = acharCodigo(titulo, corpo);
  return achado ? textoParaCopiar(achado) : null;
}
