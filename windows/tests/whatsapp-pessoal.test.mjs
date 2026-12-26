// WhatsApp pessoal (J1): as frases e a ordem da tela. As regras de quem é lido, a cifra e a ponte
// falsa estão em src-tauri/src/whatsapp/ (pessoal.rs, store.rs, provider.rs).

import { test } from "node:test";
import assert from "node:assert/strict";
import { flush } from "./helpers.mjs";
import { installFakeDom } from "./fakedom.mjs";
import { emit, internals, resetCalls } from "./tauri.mjs";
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

const { root } = installFakeDom();
document.addEventListener = () => {};
document.removeEventListener = () => {};
const { whatsappPessoalSection } = await import(
  "../src/settings/whatsapp-pessoal.ts"
);
const { h } = await import("../src/views/dom.ts");
const originalInvoke = internals.invoke;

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

const makePessoalView = (over = {}) => ({
  prefs: {
    enabled: true,
    autoStart: false,
    bridgePath: "",
    port: 8081,
    approvalPort: 8082,
  },
  bridgeDir: "C:/lumen/wa-pessoal",
  bridgeRunning: false,
  link: { state: "connected" },
  me: "+55 11 90000-0000",
  chats: [chat("c1", "Ana", "individual", false, 5)],
  store: "ok",
  storedMessages: 5,
  storedChats: 1,
  audioQueued: 0,
  ...over,
});

const makeHost = () => ({
  toggle: (on, onChange) => {
    const el = h("button", {
      role: "switch",
      class: on ? "switch on" : "switch",
      "aria-checked": String(on),
    });
    el.addEventListener("click", () => {
      const next = el.getAttribute("aria-checked") !== "true";
      el.classList.toggle("on", next);
      el.setAttribute("aria-checked", String(next));
      onChange(next);
    });
    return el;
  },
});

test("Erase all copies exige confirmação inline, cancela sem apagar, mostra status no sucesso e erro na falha", async () => {
  resetCalls();
  let eraseCalls = 0;
  let eraseMode = "ok";
  let resolveErase = null;
  internals.invoke = async (cmd, args) => {
    if (cmd === "pessoal_settings") return makePessoalView();
    if (cmd === "chat_proprio_settings") return null;
    if (cmd === "pessoal_erase_all") {
      eraseCalls++;
      if (eraseMode === "pending") {
        return await new Promise((resolve) => {
          resolveErase = resolve;
        });
      }
      if (eraseMode === "fail") throw new Error("vault locked");
      return undefined;
    }
    return originalInvoke(cmd, args);
  };

  try {
    const page = root();
    const section = whatsappPessoalSection(makeHost());
    section.isConnected = true;
    page.append(section);
    await flush();

    const eraseBtn = page
      .find("button")
      .find((b) => b.textContent === "Erase all copies");
    assert.ok(eraseBtn, "botão Erase all copies presente");
    assert.equal(eraseBtn.style.display, "");

    // 1) Primeiro clique abre confirmação inline e NÃO chama pessoal_erase_all
    eraseBtn.fire("click");
    assert.equal(eraseCalls, 0, "não apaga no primeiro clique");
    let confirmBanner = page.find(".hub-confirm-banner")[0];
    assert.ok(confirmBanner, "abre banner de confirmação inline");

    // 2) Cancelar fecha o banner sem chamar pessoal_erase_all
    const cancelBtn = confirmBanner
      .find("button")
      .find((b) => b.textContent === "Cancel");
    assert.ok(cancelBtn, "botão Cancel presente");
    cancelBtn.fire("click");
    assert.equal(page.find(".hub-confirm-banner").length, 0);
    assert.equal(eraseCalls, 0, "cancelar não apaga");

    // 3) Confirmar desabilita o botão durante a chamada e mostra statusBanner ao concluir
    eraseMode = "pending";
    eraseBtn.fire("click");
    confirmBanner = page.find(".hub-confirm-banner")[0];
    const confirmBtn = confirmBanner
      .find("button")
      .find((b) => b.classList.contains("danger"));
    assert.ok(confirmBtn, "botão de confirmação destrutiva presente");
    confirmBtn.fire("click");
    assert.equal(eraseCalls, 1);
    assert.equal(eraseBtn.disabled, true, "desabilita eraseBtn enquanto apaga");

    resolveErase();
    await flush();
    assert.equal(eraseBtn.disabled, false, "reabilita eraseBtn após concluir");
    const okBanners = page
      .find(".notice")
      .filter((el) => el.classList.contains("ok"));
    assert.equal(okBanners.length, 1, "exibe statusBanner de sucesso");
    assert.equal(okBanners[0].getAttribute("role"), "status");

    // 4) Falha ao apagar exibe userErrorBanner e reabilita o botão
    eraseMode = "fail";
    eraseBtn.fire("click");
    confirmBanner = page.find(".hub-confirm-banner")[0];
    confirmBanner
      .find("button")
      .find((b) => b.classList.contains("danger"))
      .fire("click");
    await flush();
    assert.equal(eraseCalls, 2);
    assert.equal(eraseBtn.disabled, false, "reabilita eraseBtn após erro");
    const errBanners = page.find(".user-error-banner");
    assert.equal(errBanners.length, 1, "exibe userErrorBanner na falha");
    assert.equal(errBanners[0].getAttribute("role"), "alert");
    assert.equal(
      page.find(".notice").filter((el) => el.classList.contains("ok")).length,
      0,
    );

    // 5) Redesenho quando storedChats cai para 0 fecha confirmação aberta e esconde eraseBtn
    eraseBtn.fire("click");
    assert.equal(page.find(".hub-confirm-banner").length, 1);
    emit(
      "whatsapp-pessoal",
      makePessoalView({ storedChats: 0, storedMessages: 0 }),
    );
    await flush();
    assert.equal(
      page.find(".hub-confirm-banner").length,
      0,
      "fecha confirmação aberta ao redesenhar",
    );
    assert.equal(
      eraseBtn.style.display,
      "none",
      "esconde eraseBtn quando storedChats cai para 0",
    );
  } finally {
    internals.invoke = originalInvoke;
  }
});

test("WhatsApp pessoal: confirmação por linha, reconciliação em redesenho, erro junto à lista e preservação do Erase", async () => {
  resetCalls();
  let failNoRead = false;
  let failGroup = false;
  internals.invoke = async (cmd, args) => {
    if (cmd === "pessoal_settings") {
      return makePessoalView({
        chats: [
          chat("c1", "Ana", "individual", false, 5),
          chat("g1", "Equipe", "groupOn", true, 3),
        ],
        storedChats: 2,
        storedMessages: 8,
      });
    }
    if (cmd === "chat_proprio_settings") return null;
    if (cmd === "pessoal_set_no_read") {
      if (failNoRead) throw new Error("falha no_read");
      return undefined;
    }
    if (cmd === "pessoal_set_group") {
      if (failGroup) throw new Error("falha group");
      return undefined;
    }
    return originalInvoke(cmd, args);
  };

  try {
    const page = root();
    const section = whatsappPessoalSection(makeHost());
    section.isConnected = true;
    page.append(section);
    await flush();

    // 1) Clicking "Don't read this chat" mounts banner in that row's own slot
    const noReadBtn1 = page
      .find("button")
      .find((b) => b.textContent === "Don’t read this chat");
    assert.ok(noReadBtn1);
    noReadBtn1.fire("click");
    const rowWrapper1 = noReadBtn1.parentNode.parentNode;
    const rowConfirmBanner = rowWrapper1.querySelector(".hub-confirm-banner");
    assert.ok(
      rowConfirmBanner,
      "confirmação abre imediatamente abaixo da linha clicada",
    );

    // 2) Live whatsapp-pessoal event keeps row confirmation open & re-anchors focus trigger
    emit(
      "whatsapp-pessoal",
      makePessoalView({
        chats: [
          chat("c1", "Ana", "individual", false, 6),
          chat("g1", "Equipe", "groupOn", true, 3),
        ],
        storedChats: 2,
        storedMessages: 9,
      }),
    );
    await flush();
    const refreshedNoReadBtn = page
      .find("button")
      .find((b) => b.textContent === "Don’t read this chat");
    assert.notEqual(
      refreshedNoReadBtn,
      noReadBtn1,
      "linha foi redesenhada com novo botão",
    );
    const refreshedBanner =
      refreshedNoReadBtn.parentNode.parentNode.querySelector(
        ".hub-confirm-banner",
      );
    assert.ok(refreshedBanner, "confirmação permanece aberta após redesenho");
    refreshedBanner.fire("keydown", { key: "Escape" });
    assert.equal(
      document.activeElement,
      refreshedNoReadBtn,
      "Escape restaura foco no botão atualizado da linha",
    );

    // 3) If target chat disappears during redraw, confirmation closes and focus moves to chatList
    refreshedNoReadBtn.fire("click");
    assert.equal(page.find(".hub-confirm-banner").length, 1);
    emit(
      "whatsapp-pessoal",
      makePessoalView({
        chats: [chat("g1", "Equipe", "groupOn", true, 3)],
        storedChats: 1,
        storedMessages: 3,
      }),
    );
    await flush();
    assert.equal(page.find(".hub-confirm-banner").length, 0);
    assert.equal(
      document.activeElement.getAttribute("tabindex"),
      "-1",
      "foco vai para a lista de conversas quando o alvo some",
    );

    // 4) Live redraw with storedChats > 0 preserves open Erase all copies confirmation
    const eraseBtn = page
      .find("button")
      .find((b) => b.textContent === "Erase all copies");
    eraseBtn.fire("click");
    assert.equal(page.find(".hub-confirm-banner").length, 1);
    emit(
      "whatsapp-pessoal",
      makePessoalView({
        chats: [chat("g1", "Equipe", "groupOn", true, 4)],
        storedChats: 1,
        storedMessages: 4,
      }),
    );
    await flush();
    assert.equal(
      page.find(".hub-confirm-banner").length,
      1,
      "mantém confirmação de Erase aberta enquanto storedChats > 0",
    );

    // 5) Failed pessoalSetGroup / pessoalSetNoRead renders error banner adjacent to chatList (inside body)
    failGroup = true;
    const grpBtn = page
      .find("button")
      .find((b) => b.textContent === "Stop reading this group");
    grpBtn.fire("click");
    await flush();
    const errBanner = page.find(".user-error-banner")[0];
    assert.ok(errBanner, "exibe erro de ação de conversa");
    const chatListEl = page.querySelector('[tabindex="-1"]');
    assert.equal(
      errBanner.parentNode.parentNode,
      chatListEl.parentNode,
      "erro de conversa aparece junto à lista dentro de body",
    );

    failNoRead = true;
    const grpNoReadBtn = page
      .find("button")
      .find((b) => b.textContent === "Don’t read this chat");
    grpNoReadBtn.fire("click");
    const confirmBtn = page
      .find(".hub-confirm-banner")[0]
      .find("button")
      .find((b) => b.classList.contains("danger"));
    confirmBtn.fire("click");
    await flush();
    assert.equal(page.find(".user-error-banner").length, 1);
  } finally {
    internals.invoke = originalInvoke;
  }
});

test("WhatsApp pessoal: runPageCleanups remove visibilitychange e cancela qrTimer imediatamente", async () => {
  resetCalls();
  const { runPageCleanups } = await import("../src/settings/context.ts");
  runPageCleanups();
  const origAdd = document.addEventListener;
  const origRemove = document.removeEventListener;
  const origVis = document.visibilityState;
  const added = [];
  const removed = [];
  document.addEventListener = (type, fn) => {
    if (type === "visibilitychange") added.push(fn);
  };
  document.removeEventListener = (type, fn) => {
    if (type === "visibilitychange") removed.push(fn);
  };
  document.visibilityState = "visible";

  let qrCalls = 0;
  internals.invoke = async (cmd, args) => {
    if (cmd === "pessoal_settings") {
      return makePessoalView({
        bridgeRunning: true,
        link: { state: "noDevice" },
      });
    }
    if (cmd === "pessoal_qr") {
      qrCalls++;
      return {
        svg: '<svg xmlns="http://www.w3.org/2000/svg"></svg>',
        expiresAt: Date.now() + 60_000,
      };
    }
    if (cmd === "chat_proprio_settings") return null;
    return originalInvoke(cmd, args);
  };

  try {
    const page = root();
    const section = whatsappPessoalSection(makeHost());
    section.isConnected = true;
    page.append(section);
    await flush();
    assert.equal(added.length, 1);
    assert.equal(qrCalls, 1);

    runPageCleanups();
    assert.equal(
      removed.length,
      1,
      "remove listener visibilitychange no unmount",
    );
    assert.equal(removed[0], added[0]);
  } finally {
    document.addEventListener = origAdd;
    document.removeEventListener = origRemove;
    document.visibilityState = origVis;
    internals.invoke = originalInvoke;
  }
});
