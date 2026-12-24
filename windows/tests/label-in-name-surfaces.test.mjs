import assert from "node:assert/strict";
import { test } from "node:test";
import { installFakeDom } from "./fakedom.mjs";
import { flush } from "./helpers.mjs";
import { internals } from "./tauri.mjs";

installFakeDom();

const { botaoCopiarCodigo } = await import("../src/views/copiar-codigo.ts");

test("botaoCopiarCodigo omits overriding aria-label, sets type=button, and attaches describeControl", async () => {
  const host = document.createElement("div");
  const origInvoke = internals.invoke;
  internals.invoke = (cmd) => {
    if (cmd === "avisos_windows_copy") return Promise.resolve(true);
    return origInvoke(cmd);
  };
  try {
    const btn = botaoCopiarCodigo(
      "Seu código de verificação é 482910",
      "",
      host,
    );
    assert.ok(btn, "expected copy button for verification code");
    assert.equal(btn.getAttribute("type"), "button");
    assert.equal(btn.getAttribute("aria-label"), null);
    assert.equal(btn.textContent, "Copiar código");

    const descId = btn.getAttribute("aria-describedby");
    assert.ok(
      descId,
      "expected aria-describedby pointing to .sr-only description",
    );
    const descEl = host.find(".sr-only").find((el) => el.id === descId);
    assert.ok(descEl, "expected .sr-only description inside host container");
    assert.equal(descEl.textContent, "Código de verificação");

    btn.fire("click");
    await flush();
    assert.equal(btn.textContent, "Copiado");
  } finally {
    internals.invoke = origInvoke;
  }
});
