// Regressão de CSS: garante que o hover do botão Meu Dia na barra da Ilha
// preserva o preenchimento âmbar (--hub-accent), o texto escuro (--hub-on-accent)
// e o feedback de brilho, sem elevar a especificidade de .header-actions button:hover.

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import test from "node:test";

const styleCss = readFileSync(
  resolve(import.meta.dirname, "../src/style.css"),
  "utf8",
);

test(".header-actions .header-meu-dia:hover preserves amber fill, dark text, and brightness filter", () => {
  const hoverRule = styleCss.match(
    /\.header-actions\s+\.header-meu-dia:hover\s*\{([^}]*)\}/s,
  );
  assert.ok(
    hoverRule,
    "style.css should define .header-actions .header-meu-dia:hover",
  );
  const body = hoverRule[1];
  assert.match(
    body,
    /background:\s*var\(--hub-accent\)\s*;/,
    ".header-actions .header-meu-dia:hover must re-declare background: var(--hub-accent)",
  );
  assert.match(
    body,
    /color:\s*var\(--hub-on-accent\)\s*;/,
    ".header-actions .header-meu-dia:hover must re-declare color: var(--hub-on-accent)",
  );
  assert.match(
    body,
    /filter:\s*brightness\(1\.07\)\s*;/,
    ".header-actions .header-meu-dia:hover must keep filter: brightness(1.07)",
  );
});

test(".header-actions button:hover does not add :not() that would raise specificity over sibling pills", () => {
  assert.match(
    styleCss,
    /\.header-actions\s+button:hover\s*\{/,
    "style.css should keep .header-actions button:hover at (0, 2, 1) specificity",
  );
  assert.doesNotMatch(
    styleCss,
    /\.header-actions\s+button:not\([^)]*\):hover/,
    ".header-actions button:hover must not use :not(...) which raises specificity above .header-actions .plan-pill:hover",
  );
});
