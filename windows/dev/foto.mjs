// uso: node foto.mjs <pastaSaida> <largura>x<altura>[,...] nome=url ...
import { spawn } from "node:child_process";
import { mkdirSync, writeFileSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
const [out, vps, ...pages] = process.argv.slice(2);
mkdirSync(out, { recursive: true });
const prof = mkdtempSync(join(tmpdir(), "foto-"));
const edge = spawn(
  "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe",
  [
    "--headless=new",
    "--remote-debugging-port=0",
    "--no-first-run",
    "--hide-scrollbars",
    `--user-data-dir=${prof}`,
    "about:blank",
  ],
  { stdio: ["ignore", "ignore", "pipe"] },
);
const base = await new Promise((ok, no) => {
  let s = "";
  edge.stderr.on("data", (d) => {
    s += d;
    const m = s.match(/ws:\/\/([^/]+)/);
    if (m) ok(`http://${m[1]}`);
  });
  setTimeout(() => no(new Error("edge não abriu " + s)), 15000);
});
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function shot(name, url, vp) {
  const [w, h] = vp.split("x").map(Number);
  const t = await (
    await fetch(`${base}/json/new?about:blank`, { method: "PUT" })
  ).json();
  const ws = new WebSocket(t.webSocketDebuggerUrl);
  await new Promise((r) => (ws.onopen = r));
  let id = 0;
  const wait = new Map();
  const errs = new Set();
  ws.onmessage = (e) => {
    const m = JSON.parse(e.data);
    if (m.id) wait.get(m.id)?.(m.result);
    if (m.method === "Runtime.exceptionThrown")
      errs.add(
        (
          m.params.exceptionDetails.exception?.description ??
          m.params.exceptionDetails.text
        )
          .split("\n")
          .slice(0, 2)
          .join(" ")
          .slice(0, 200),
      );
    if (m.method === "Runtime.consoleAPICalled" && m.params.type === "error")
      errs.add(
        m.params.args
          .map((a) => a.value ?? a.description)
          .join(" ")
          .slice(0, 200),
      );
  };
  const cmd = (method, params = {}) =>
    new Promise((r) => {
      wait.set(++id, r);
      ws.send(JSON.stringify({ id, method, params }));
    });
  await cmd("Runtime.enable");
  await cmd("Page.enable");
  await cmd("Emulation.setDeviceMetricsOverride", {
    width: w,
    height: h,
    deviceScaleFactor: 1,
    mobile: false,
  });
  await cmd("Page.navigate", { url });
  // espera o texto da página parar de mudar (1,5 s), no máximo 25 s
  for (
    let antes = "", parado = 0, t0 = Date.now();
    Date.now() - t0 < 25000 && parado < 5;
  ) {
    await sleep(300);
    const r = await cmd("Runtime.evaluate", {
      returnByValue: true,
      expression: "(document.body?.innerText??'').trim()",
    });
    const x = r.result?.value ?? "";
    parado =
      x.length > 40 && x === antes && !/Carregando\.\.\./.test(x)
        ? parado + 1
        : 0;
    antes = x;
  }
  await sleep(400);
  const ev = await cmd("Runtime.evaluate", {
    returnByValue: true,
    expression: `(()=>{const e=document.scrollingElement;const over=[...document.querySelectorAll('button,input,select,textarea,h1,h2,h3,p,li,a')].filter(x=>{const r=x.getBoundingClientRect();return r.width>0&&r.right>innerWidth+1&&x.checkVisibility()}).slice(0,5).map(x=>x.className||x.tagName);return {larguraExtra:e.scrollWidth-innerWidth,cortados:over}})()`,
  });
  const { data } = await cmd("Page.captureScreenshot", { format: "png" });
  writeFileSync(join(out, `${name}-${w}.png`), Buffer.from(data, "base64"));
  console.log(
    name,
    vp,
    JSON.stringify(ev.result?.value),
    errs.size ? "ERROS: " + [...errs].join(" | ") : "ok",
  );
  ws.close();
  await fetch(`${base}/json/close/${t.id}`);
}
const jobs = pages.flatMap((p) => {
  const i = p.indexOf("=");
  return vps.split(",").map((v) => [p.slice(0, i), p.slice(i + 1), v]);
});
await Promise.all(
  [0, 1, 2, 3].map(async () => {
    for (let j = jobs.shift(); j; j = jobs.shift())
      await shot(...j).catch((e) => console.log(j[0], "falhou", e.message));
  }),
);
edge.kill();
await sleep(500);
try {
  rmSync(prof, { recursive: true, force: true });
} catch {}
process.exit(0);
