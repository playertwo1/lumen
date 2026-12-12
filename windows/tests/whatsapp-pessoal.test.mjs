// WhatsApp pessoal (J1): as frases e a ordem da tela. As regras de quem é lido, a cifra e a ponte
// falsa estão em src-tauri/src/whatsapp/ (pessoal.rs, store.rs, provider.rs).

import { test } from "node:test";
import assert from "node:assert/strict";
import { installFakeDom } from "./fakedom.mjs";
import {
  pessoalAudioLine,
  pessoalLinkColor,
  pessoalLinkLabel,
  pessoalMoreLabel,
  pessoalQrDelay,
  pessoalQrSrc,
  pessoalQrWanted,
  pessoalReasonLabel,
  pessoalStoreLine,
  sortChats,
} from "../src/core/whatsapp-pessoal.ts";
import { lookup, setLanguage } from "../src/i18n/i18n.ts";

installFakeDom();

const chat = (id, name, reason, group = false, copied = 0) => ({
  id,
  name,
  group,
  reason,
  copied,
  more: { count: 0, unknown: false },
});

test("o estado real da ponte vira frase em português, cada um com a sua", () => {
  setLanguage("pt-BR");
  try {
    const states = [
      { state: "off" },
      { state: "badUrl" },
      { state: "connecting" },
      { state: "noDevice" },
      { state: "connected" },
      { state: "down" },
      { state: "failed", detail: "query failed" },
    ];
    const labels = states.map((s) => pessoalLinkLabel(s, null));
    assert.equal(new Set(labels).size, states.length);
    assert.match(pessoalLinkLabel({ state: "down" }), /fora do ar/);
    assert.match(pessoalLinkLabel({ state: "noDevice" }), /nenhum aparelho/);
    assert.match(
      pessoalLinkLabel({ state: "failed", detail: "query failed" }),
      /query failed/,
    );
    assert.match(
      pessoalLinkLabel({ state: "connected" }, "+55 11 90000-0000"),
      /\+55 11 90000-0000/,
    );
    // Nenhuma saiu em inglês: todas têm tradução.
    for (const key of [
      "The bridge is down: nothing answers on its port",
      "The bridge is up, but no phone is linked to this number yet",
      "Don’t read this chat",
    ]) {
      assert.equal(typeof lookup(key), "string", key);
    }
  } finally {
    setLanguage("en");
  }
});

test("a cor do ponto: verde conectada, âmbar a caminho, vermelho fora do ar", () => {
  assert.equal(pessoalLinkColor({ state: "connected" }), "#22C55E");
  assert.equal(pessoalLinkColor({ state: "noDevice" }), "#F5B83D");
  assert.equal(pessoalLinkColor({ state: "off" }), "#6B7079");
  assert.equal(pessoalLinkColor({ state: "down" }), "#F4505E");
});

test("cada motivo tem a sua frase e a ordem da tela é individuais, grupos ligados, grupos não ligados, não ler", () => {
  const reasons = ["individual", "groupOn", "groupOff", "noRead", "notAChat"];
  assert.equal(new Set(reasons.map(pessoalReasonLabel)).size, reasons.length);
  const sorted = sortChats([
    chat("n", "Zé", "noRead"),
    chat("g2", "Grupo B", "groupOff", true),
    chat("s", "Status", "notAChat"),
    chat("i2", "Bia", "individual"),
    chat("g1", "Grupo A", "groupOn", true),
    chat("i1", "Ana", "individual"),
  ]);
  assert.deepEqual(
    sorted.map((c) => c.id),
    ["i1", "i2", "g1", "g2", "n"],
  );
});

test("a linha da cópia cifrada só tem contagens, e avisa quando não há chave", () => {
  const line = pessoalStoreLine({
    store: "ok",
    storedMessages: 12,
    storedChats: 3,
  });
  assert.match(line, /12/);
  assert.match(line, /3/);
  assert.match(line, /Gerenciador de Credenciais|Credential Manager/);
  assert.notEqual(
    pessoalStoreLine({ store: "noKey", storedMessages: 0, storedChats: 0 }),
    line,
  );
  assert.notEqual(
    pessoalStoreLine({ store: "reset", storedMessages: 0, storedChats: 0 }),
    pessoalStoreLine({ store: "ok", storedMessages: 0, storedChats: 0 }),
  );
});

test('o que a janela de 48 h deixou de fora vira "e mais N mensagens", sem número quando a ponte não deixou contar', () => {
  setLanguage("pt-BR");
  try {
    assert.equal(pessoalMoreLabel({ count: 0, unknown: false }), "");
    assert.equal(pessoalMoreLabel(undefined), "");
    assert.equal(
      pessoalMoreLabel({ count: 1, unknown: false }),
      "e mais 1 mensagem",
    );
    assert.equal(
      pessoalMoreLabel({ count: 12, unknown: false }),
      "e mais 12 mensagens",
    );
    assert.equal(
      pessoalMoreLabel({ count: 12, unknown: true }),
      "e mais mensagens",
    );
    assert.equal(
      pessoalMoreLabel({ count: 0, unknown: true }),
      "e mais mensagens",
    );
    assert.equal(pessoalAudioLine(0), "");
    assert.match(pessoalAudioLine(3), /3/);
    assert.match(pessoalAudioLine(3), /transcrição/);
  } finally {
    setLanguage("en");
  }
});

test("o QR só é pedido com a ponte do Lumen no ar, ligada e sem aparelho; some ao vincular", () => {
  const view = (state, over = {}) => ({
    prefs: { enabled: true },
    bridgeRunning: true,
    link: { state },
    ...over,
  });
  assert.equal(pessoalQrWanted(view("noDevice")), true);
  assert.equal(pessoalQrWanted(view("connected")), false);
  assert.equal(pessoalQrWanted(view("connecting")), false);
  assert.equal(pessoalQrWanted(view("down")), false);
  assert.equal(
    pessoalQrWanted(view("noDevice", { bridgeRunning: false })),
    false,
    "ponte iniciada à mão: sem QR",
  );
  assert.equal(
    pessoalQrWanted(view("noDevice", { prefs: { enabled: false } })),
    false,
  );
  assert.equal(pessoalQrWanted(null), false);
});

test("o QR é pedido de novo pouco antes de expirar, entre 5 e 60 s, e a cada 20 s sem hora", () => {
  const now = 1_000_000;
  assert.equal(pessoalQrDelay(now + 30_000, now), 28_000);
  assert.equal(pessoalQrDelay(now + 3_000, now), 5_000);
  assert.equal(pessoalQrDelay(now - 10_000, now), 5_000);
  assert.equal(pessoalQrDelay(now + 600_000, now), 60_000);
  assert.equal(pessoalQrDelay(null, now), 20_000);
  assert.equal(pessoalQrDelay(undefined, now), 20_000);
});

test("o SVG do QR vira endereço de imagem, nunca HTML", () => {
  const src = pessoalQrSrc(
    '<svg xmlns="http://www.w3.org/2000/svg"><rect/></svg>',
  );
  assert.ok(src.startsWith("data:image/svg+xml;charset=utf-8,%3Csvg"), src);
  assert.ok(!src.includes("<"));
});
