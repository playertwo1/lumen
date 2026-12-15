import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const PAINEL_CSS = readFileSync(join(here, "../src/painel/painel.css"), "utf8");

test("painel.css declara .pn como container inline-size sem duplicar .pn-split.pn-dia na base", () => {
  const pnBlock = PAINEL_CSS.match(/(?:^|\n)\.pn\s*\{[^}]*\}/)?.[0] ?? "";
  assert.match(pnBlock, /container-type\s*:\s*inline-size/);

  const beforeMedia820 = PAINEL_CSS.split("@media (max-width: 820px)")[0] ?? "";
  const baseDiaMatches =
    beforeMedia820.match(/\.pn-split\.pn-dia\s*\{[^}]*\}/g) ?? [];
  assert.equal(
    baseDiaMatches.length,
    1,
    "deve existir apenas uma regra base .pn-split.pn-dia antes dos breakpoints estreitos",
  );
  assert.match(
    baseDiaMatches[0],
    /grid-template-columns\s*:\s*minmax\(320px,\s*43%\)\s+minmax\(0,\s*1fr\)/,
  );
});

test("painel.css define container queries em 820px, 760px, 680px e 600px em ordem decrescente", () => {
  const idx820 = PAINEL_CSS.indexOf("@container pn (max-width: 820px)");
  const idx760 = PAINEL_CSS.indexOf("@container pn (max-width: 760px)");
  const idx680 = PAINEL_CSS.indexOf("@container pn (max-width: 680px)");
  const idx600 = PAINEL_CSS.indexOf("@container pn (max-width: 600px)");

  assert.ok(idx820 > 0, "deve existir @container pn (max-width: 820px)");
  assert.ok(idx760 > idx820, "@container 760px deve vir depois de 820px");
  assert.ok(idx680 > idx760, "@container 680px deve vir depois de 760px");
  assert.ok(idx600 > idx680, "@container 600px deve vir depois de 680px");

  const block820 = PAINEL_CSS.slice(idx820, idx760);
  assert.match(block820, /\.pn-center\s*\{[^}]*display\s*:\s*contents/);
  assert.match(
    block820,
    /\.pn-tabs\s*\{[^}]*grid-column\s*:\s*1\s*\/\s*-1[^}]*flex-wrap\s*:\s*wrap/s,
  );

  const block760 = PAINEL_CSS.slice(idx760, idx680);
  assert.match(
    block760,
    /\.pn-split\.pn-dia\s*\{[^}]*grid-template-columns\s*:\s*minmax\(240px,\s*44%\)\s+minmax\(0,\s*1fr\)/,
  );

  const block680 = PAINEL_CSS.slice(idx680, idx600);
  assert.match(
    block680,
    /\.pn-pills\s*\{[^}]*grid-column\s*:\s*1\s*\/\s*-1[^}]*repeat\(auto-fit,\s*minmax\(120px,\s*1fr\)\)/s,
  );

  const block600 = PAINEL_CSS.slice(idx600);
  assert.match(
    block600,
    /\.pn-split\.pn-dia\s*\{[^}]*grid-template-columns\s*:\s*minmax\(0,\s*1fr\)/,
  );
  assert.match(block600, /overflow-y\s*:\s*auto/);
});
