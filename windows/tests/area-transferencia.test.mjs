import { test } from "node:test";
import assert from "node:assert/strict";
import { installFakeDom } from "./fakedom.mjs";
import { calls, internals, resetCalls } from "./tauri.mjs";

installFakeDom();
window.__TAURI_INTERNALS__ = internals;

const { clipboardKeyCommand, detalhe, idade, resumoArquivos, umaLinha } =
  await import("../src/core/area-transferencia.ts");
const { VIEW_LAYOUTS } = await import("../src/core/layout.ts");
const { SHORTCUTS, effective, islandKeyAction } = await import(
  "../src/core/shortcuts.ts"
);
const { runGlobalShortcut } = await import("../src/island/shortcuts.ts");
const { State } = await import("../src/core/state.ts");
const { buildClipboardView, buildOcrView } = await import(
  "../src/views/area-transferencia.ts"
);

const NOW = 1_000_000_000_000;

function flush() {
  return new Promise((r) => setTimeout(r, 0));
}

function makeActions() {
  const events = [];
  return {
    events,
    actions: {
      setView: (v) => events.push(["setView", v]),
      cancelDrop: () => {},
      draftDroppedFile: async () => {},
      collapse: () => events.push(["collapse"]),
      foldApproval: () => {},
      setFocus: () => {},
      openTerminal: () => {},
      openTarget: () => {},
      openUrl: () => {},
      decide: () => {},
      answer: () => {},
      answerInTerminal: () => {},
      toggleSound: () => {},
      setVolume: () => {},
      setAutoClose: () => {},
      openSettingsWindow: () => {},
      blip: () => events.push(["blip"]),
      chooseOutfit: () => {},
      previewOutfit: () => {},
      keyboard: () => {},
      holdOpen: () => {},
      launched: () => {},
      closePainel: () => {},
      showCardFor: () => {},
      openChat: () => {},
      openPainelAt: () => {},
    },
  };
}

function withInvoke(handler, fn) {
  const prev = internals.invoke;
  resetCalls();
  internals.invoke = async (cmd, args) => {
    if (cmd === "plugin:event|listen") return prev(cmd, args);
    calls.push([cmd, args]);
    return handler(cmd, args);
  };
  return Promise.resolve()
    .then(fn)
    .finally(() => {
      internals.invoke = prev;
    });
}

function keyEvent(props) {
  let prevented = false;
  let stopped = false;
  return {
    key: "",
    code: "",
    ctrlKey: false,
    altKey: false,
    shiftKey: false,
    metaKey: false,
    isComposing: false,
    target: null,
    preventDefault() {
      prevented = true;
    },
    stopPropagation() {
      stopped = true;
    },
    get prevented() {
      return prevented;
    },
    get stopped() {
      return stopped;
    },
    ...props,
  };
}

test("a idade de um item em português curto", () => {
  assert.equal(idade(NOW - 5_000, NOW), "agora");
  assert.equal(idade(NOW - 5 * 60_000, NOW), "há 5 min");
  assert.equal(idade(NOW - 3 * 3_600_000, NOW), "há 3 h");
  assert.equal(idade(NOW - 2 * 86_400_000, NOW), "há 2 d");
  assert.equal(
    idade(NOW + 60_000, NOW),
    "agora",
    "um relógio adiantado não dá idade negativa",
  );
});

test("a lista mostra a primeira linha com texto, numa linha só", () => {
  assert.equal(umaLinha("\n\n  olá   mundo  \nsegunda"), "olá mundo");
  assert.equal(umaLinha("   \n "), "");
});

test("a linha de baixo diz o que o item é", () => {
  const texto = {
    id: 1,
    kind: "text",
    preview: "a\nb",
    chars: 3,
    thumb: "",
    width: 0,
    height: 0,
    pinned: false,
    atMs: NOW - 120_000,
  };
  assert.equal(detalhe(texto, NOW), "há 2 min · 3 caracteres · 2+ linhas");
  assert.equal(
    detalhe({ ...texto, preview: "a", chars: 1 }, NOW),
    "há 2 min · 1 caractere",
  );
  assert.equal(
    detalhe({ ...texto, lines: 18 }, NOW),
    "há 2 min · 3 caracteres · 18 linhas",
  );
  const imagem = {
    ...texto,
    kind: "image",
    preview: "",
    chars: 0,
    width: 800,
    height: 600,
  };
  assert.equal(detalhe(imagem, NOW), "há 2 min · imagem 800×600");
  assert.equal(
    detalhe({ ...imagem, sourceApp: "Figma", width: 1280, height: 720 }, NOW),
    "há 2 min · Figma · imagem 1280×720",
  );
  assert.equal(
    detalhe({ ...texto, preview: "a", chars: 52, sourceApp: "VS Code" }, NOW),
    "há 2 min · VS Code · 52 caracteres",
  );
  const arquivos = {
    ...texto,
    kind: "files",
    preview: "",
    chars: 0,
    sourceApp: "Explorer",
    files: [
      "C:\\Users\\Public\\relatorio-q4.pdf",
      "C:\\Users\\Public\\resumo.xlsx",
      "C:\\Users\\Public\\notas.txt",
    ],
  };
  assert.equal(detalhe(arquivos, NOW), "há 2 min · Explorer · 3 arquivos");
  assert.equal(
    resumoArquivos(arquivos.files),
    "relatorio-q4.pdf (+2 arquivos)",
  );
  assert.equal(resumoArquivos(["C:\\solo.txt"]), "solo.txt");
});

test("Ajustes abre painel inline, altera limite e apps ignorados, e prévia oferece Ignorar app", async () => {
  const prefs = {
    enabled: true,
    maxItems: 50,
    excludedApps: ["keepassxc"],
  };
  let pinnedImg = false;

  await withInvoke(
    (cmd, args) => {
      if (cmd === "clipboard_get_prefs") return { ...prefs };
      if (cmd === "clipboard_set_prefs") {
        if (typeof args.maxItems === "number") prefs.maxItems = args.maxItems;
        if (Array.isArray(args.excludedApps))
          prefs.excludedApps = args.excludedApps;
        return { ...prefs };
      }
      if (cmd === "clipboard_pin") {
        pinnedImg = args.pinned;
        return true;
      }
      if (cmd === "clipboard_search") {
        return {
          enabled: true,
          totalMatches: 2,
          totalItems: 2,
          pinnedCount: pinnedImg ? 1 : 0,
          maxItems: prefs.maxItems,
          items: [
            {
              id: 1,
              kind: "image",
              preview: "",
              snippet: "",
              chars: 0,
              lines: 0,
              thumb: "data:image/png;base64,AA==",
              width: 1280,
              height: 720,
              pinned: pinnedImg,
              atMs: NOW - 60_000,
              sourceApp: "Figma",
              sourceAppId: "figma",
              files: [],
              persisted: false,
            },
            {
              id: 2,
              kind: "files",
              preview: "",
              snippet: "",
              chars: 0,
              lines: 0,
              thumb: "",
              width: 0,
              height: 0,
              pinned: false,
              atMs: NOW - 120_000,
              sourceApp: "Explorer",
              sourceAppId: "explorer",
              files: [
                "C:\\Docs\\relatorio-q4.pdf",
                "C:\\Docs\\anexo.pdf",
                "C:\\Docs\\planilha.xlsx",
              ],
              persisted: true,
            },
          ],
        };
      }
      if (cmd === "clipboard_get_item") {
        return {
          id: 1,
          kind: "image",
          text: "",
          chars: 0,
          lines: 0,
          thumb: "data:image/png;base64,AA==",
          width: 1280,
          height: 720,
          pinned: pinnedImg,
          atMs: NOW - 60_000,
          sourceApp: "Figma",
          sourceAppId: "figma",
          files: [],
          persisted: false,
        };
      }
      return null;
    },
    async () => {
      const { actions } = makeActions();
      const view = buildClipboardView(actions);
      view.sync();
      await flush();

      // Linha de arquivos exibe resumo + sourceApp no detalhe
      const lines = view.el.find(".cb-line").map((n) => n.textContent);
      assert.ok(lines.includes("relatorio-q4.pdf (+2 arquivos)"));
      const metas = view.el.find(".cb-meta").map((n) => n.textContent);
      assert.ok(metas.some((m) => m.includes("Figma · imagem 1280×720")));
      assert.ok(metas.some((m) => m.includes("Explorer · 3 arquivos")));

      // Abrir Ajustes carrega prefs e exibe chip inicial
      const settingsBtn = view.el.find(".cb-settings-btn")[0];
      settingsBtn.fire("click");
      await flush();
      assert.equal(settingsBtn.getAttribute("aria-expanded"), "true");
      assert.ok(calls.some(([c]) => c === "clipboard_get_prefs"));
      assert.equal(view.el.find(".cb-chip").length, 1);

      // Alterar limite para 200
      const btn200 = view.el
        .find(".cb-limit-btn")
        .find((b) => b.textContent === "200");
      btn200.fire("click");
      await flush();
      assert.ok(
        calls.some(
          ([c, a]) => c === "clipboard_set_prefs" && a.maxItems === 200,
        ),
      );

      // Adicionar app ignorado pelo input
      const input = view.el.find(".cb-exclude-input")[0];
      input.value = "1Password.exe";
      view.el.find(".cb-exclude-add")[0].fire("click");
      await flush();
      assert.ok(
        calls.some(
          ([c, a]) =>
            c === "clipboard_set_prefs" &&
            Array.isArray(a.excludedApps) &&
            a.excludedApps.includes("1password"),
        ),
      );

      // Abrir prévia e clicar em "Ignorar app" exclui o sourceAppId ("figma")
      view.el.fire("keydown", keyEvent({ key: " ", code: "Space" }));
      await flush();
      const ignoreBtn = view.el.find(".cb-ignore-app")[0];
      assert.equal(ignoreBtn.style.display, "");
      ignoreBtn.fire("click");
      await flush();
      assert.ok(
        calls.some(
          ([c, a]) =>
            c === "clipboard_set_prefs" &&
            Array.isArray(a.excludedApps) &&
            a.excludedApps.includes("figma"),
        ),
      );

      // Fixar imagem com persisted=false mostra nota de sessão
      view.el.fire("keydown", keyEvent({ key: "p", ctrlKey: true }));
      await flush();
      await flush();
      assert.equal(
        view.el.find(".cb-note")[0].textContent,
        "Imagem fixada só nesta sessão",
      );
    },
  );
});

test("as duas telas novas têm geometria e os dois atalhos vêm ligados", () => {
  assert.ok(
    VIEW_LAYOUTS.clipboard.height <= 320 && VIEW_LAYOUTS.ocr.height <= 320,
    "cabem na janela de 320",
  );
  for (const id of ["clipboardHistory", "ocrScreen"]) {
    const def = SHORTCUTS.find((d) => d.id === id);
    assert.ok(def, id);
    assert.equal(effective(def, {}).enabled, true, id);
  }
});

test("Ctrl+Alt+H chama takeKeyboard e Ctrl+Shift+P na view clipboard fica para o item", () => {
  const seen = [];
  const host = {
    alert: (v) => seen.push(["alert", v]),
    setView: () => {},
    collapse: () => {},
    emote: () => {},
    setPinned: () => {},
    takeKeyboard: () => seen.push(["takeKeyboard"]),
    wardrobeAnywhere: () => {},
    canLeaveIsland: () => true,
    flyOutOrHome: () => {},
    viewCommand: () => {},
  };
  runGlobalShortcut(host, "clipboardHistory", () => seen.push(["resume"]));
  assert.deepEqual(seen, [
    ["resume"],
    ["alert", "clipboard"],
    ["takeKeyboard"],
  ]);

  const ctrlShiftP = {
    key: "P",
    code: "KeyP",
    ctrlKey: true,
    altKey: false,
    shiftKey: true,
    metaKey: false,
  };
  assert.equal(
    islandKeyAction(ctrlShiftP, { view: "clipboard", inTextField: true }),
    null,
  );
  assert.deepEqual(
    islandKeyAction(ctrlShiftP, { view: "overview", inTextField: false }),
    { kind: "pin" },
  );
});

test("falha ao buscar histórico mostra erro pt-BR e botão Tentar novamente", async () => {
  let fail = true;
  await withInvoke(
    (cmd) => {
      if (cmd === "clipboard_search") {
        if (fail) return null;
        return {
          enabled: true,
          totalMatches: 1,
          totalItems: 1,
          pinnedCount: 0,
          items: [
            {
              id: 10,
              kind: "text",
              preview: "recuperado",
              snippet: "recuperado",
              chars: 10,
              lines: 1,
              thumb: "",
              width: 0,
              height: 0,
              pinned: false,
              atMs: NOW,
            },
          ],
        };
      }
      return null;
    },
    async () => {
      const { actions } = makeActions();
      const view = buildClipboardView(actions);
      view.sync();
      await flush();

      const err = view.el.find(".cb-error")[0];
      assert.ok(err, "deve renderizar banner de erro");
      assert.match(err.textContent, /Não consegui carregar o histórico/);

      const retry = view.el.find(".cb-retry")[0];
      assert.equal(retry.textContent, "Tentar novamente");

      fail = false;
      retry.fire("click");
      await flush();

      assert.equal(view.el.find(".cb-error").length, 0);
      assert.equal(view.el.find(".cb-row").length, 1);
    },
  );
});

test("navegação por teclado, colar seguro com fallback, prévia completa e limpeza segura", async () => {
  const fullText = `${"a".repeat(360)}deploy_prod_token`;
  let pasteOutcome = { copied: true, pasted: false, reason: "window_changed" };

  await withInvoke(
    (cmd, args) => {
      if (cmd === "clipboard_search") {
        return {
          enabled: true,
          totalMatches: 2,
          totalItems: 2,
          pinnedCount: 1,
          items: [
            {
              id: 1,
              kind: "text",
              preview: "fixo",
              snippet: "…deploy_prod_token",
              chars: fullText.length,
              lines: 4,
              thumb: "",
              width: 0,
              height: 0,
              pinned: true,
              atMs: NOW - 60_000,
            },
            {
              id: 2,
              kind: "text",
              preview: "solto",
              snippet: "solto",
              chars: 5,
              lines: 1,
              thumb: "",
              width: 0,
              height: 0,
              pinned: false,
              atMs: NOW - 120_000,
            },
          ],
        };
      }
      if (cmd === "clipboard_get_item") {
        return {
          id: args.id,
          kind: "text",
          text: fullText,
          chars: fullText.length,
          lines: 4,
          thumb: "",
          width: 0,
          height: 0,
          pinned: true,
          atMs: NOW - 60_000,
        };
      }
      if (cmd === "clipboard_paste") return pasteOutcome;
      if (cmd === "clipboard_copy") return true;
      if (cmd === "clipboard_pin") return true;
      if (cmd === "clipboard_delete") return true;
      if (cmd === "clipboard_clear_unpinned") return 1;
      if (cmd === "clipboard_clear") return undefined;
      return null;
    },
    async () => {
      const { actions, events } = makeActions();
      const view = buildClipboardView(actions);
      view.sync();
      await flush();

      // ArrowDown seleciona o segundo item
      view.el.fire("keydown", keyEvent({ key: "ArrowDown" }));
      const rows = view.el.find(".cb-row");
      assert.equal(rows[0].getAttribute("aria-selected"), "false");
      assert.equal(rows[1].getAttribute("aria-selected"), "true");

      // Enter com fallback seguro mostra "Copiado. Cole com Ctrl+V" e não colapsa
      view.el.fire("keydown", keyEvent({ key: "Enter" }));
      await flush();
      assert.ok(calls.some(([c, a]) => c === "clipboard_paste" && a.id === 2));
      assert.equal(
        view.el.find(".cb-note")[0].textContent,
        "Copiado. Cole com Ctrl+V",
      );
      assert.equal(events.filter(([e]) => e === "collapse").length, 0);

      // Alvo elevado (UIPI) mantém o aviso de cópia e não colapsa a ilha
      pasteOutcome = { copied: true, pasted: false, reason: "elevated_target" };
      view.el.fire("keydown", keyEvent({ key: "Enter" }));
      await flush();
      assert.equal(
        view.el.find(".cb-note")[0].textContent,
        "Copiado. Cole com Ctrl+V",
      );
      assert.equal(events.filter(([e]) => e === "collapse").length, 0);

      // Shift+Enter copia sem colar
      view.el.fire("keydown", keyEvent({ key: "Enter", shiftKey: true }));
      await flush();
      assert.ok(calls.some(([c, a]) => c === "clipboard_copy" && a.id === 2));

      // Ctrl+P alterna fixação do item selecionado
      view.el.fire("keydown", keyEvent({ key: "p", ctrlKey: true }));
      await flush();
      assert.ok(
        calls.some(
          ([c, a]) => c === "clipboard_pin" && a.id === 2 && a.pinned === true,
        ),
      );

      // Space fora do campo de busca abre a prévia completa via clipboard_get_item
      view.el.fire("keydown", keyEvent({ key: " ", code: "Space" }));
      await flush();
      assert.ok(
        calls.some(([c, a]) => c === "clipboard_get_item" && a.id === 2),
      );
      const pre = view.el.find(".cb-preview-pre")[0];
      assert.ok(pre, "prévia completa deve renderizar o texto inteiro");
      assert.equal(pre.textContent, fullText);

      // Escape fecha a prévia antes de fechar a ilha
      view.el.fire("keydown", keyEvent({ key: "Escape" }));
      assert.equal(events.filter(([e]) => e === "collapse").length, 0);

      // Enter com paste bem-sucedido fecha a ilha
      pasteOutcome = { copied: true, pasted: true, reason: "pasted" };
      view.el.fire("keydown", keyEvent({ key: "Enter" }));
      await flush();
      assert.equal(events.filter(([e]) => e === "collapse").length, 1);

      // Limpar histórico em 2 cliques chama clipboard_clear_unpinned e oferece "Apagar fixados também"
      const buttons = view.el.find("BUTTON");
      const clearBtn = buttons.find(
        (b) => b.textContent === "Limpar histórico",
      );
      clearBtn.fire("click");
      assert.equal(clearBtn.textContent, "Confirmar limpeza");
      const clearAllBtn = buttons.find(
        (b) => b.textContent === "Apagar fixados também",
      );
      assert.equal(clearAllBtn.style.display, "");
      clearBtn.fire("click");
      await flush();
      assert.ok(calls.some(([c]) => c === "clipboard_clear_unpinned"));

      // Delete remove item selecionado
      view.el.fire("keydown", keyEvent({ key: "Delete" }));
      await flush();
      assert.ok(calls.some(([c, a]) => c === "clipboard_delete" && a.id === 2));
    },
  );
});

test("acessibilidade: combobox-listbox, linhas achatadas sem botões, barra de ações ativa e estados fora do listbox", async () => {
  let mode = "items";
  await withInvoke(
    (cmd, args) => {
      if (cmd === "clipboard_search") {
        if (mode === "error") return null;
        if (mode === "empty") {
          return {
            enabled: true,
            totalMatches: 0,
            totalItems: 0,
            pinnedCount: 0,
            items: [],
          };
        }
        return {
          enabled: true,
          totalMatches: 2,
          totalItems: 2,
          pinnedCount: 1,
          items: [
            {
              id: 11,
              kind: "text",
              preview: "primeiro item",
              snippet: "primeiro item",
              chars: 13,
              lines: 1,
              thumb: "",
              width: 0,
              height: 0,
              pinned: true,
              atMs: NOW - 30_000,
            },
            {
              id: 22,
              kind: "text",
              preview: "segundo item",
              snippet: "segundo item",
              chars: 12,
              lines: 1,
              thumb: "",
              width: 0,
              height: 0,
              pinned: false,
              atMs: NOW - 60_000,
            },
          ],
        };
      }
      if (cmd === "clipboard_get_item") {
        return {
          id: args.id,
          kind: "text",
          text: "conteúdo completo",
          chars: 17,
          lines: 1,
          thumb: "",
          width: 0,
          height: 0,
          pinned: false,
          atMs: NOW,
        };
      }
      if (cmd === "clipboard_pin" || cmd === "clipboard_delete") return true;
      return null;
    },
    async () => {
      const { actions } = makeActions();
      const view = buildClipboardView(actions);
      view.sync();
      await flush();

      const searchInput = view.el.find(".cb-search-input")[0];
      const listbox = view.el.find(".cb-list")[0];
      assert.equal(searchInput.getAttribute("role"), "combobox");
      assert.equal(searchInput.getAttribute("aria-controls"), listbox.id);
      assert.equal(searchInput.getAttribute("aria-autocomplete"), "list");
      assert.equal(searchInput.getAttribute("aria-expanded"), "true");
      assert.equal(
        searchInput.getAttribute("aria-activedescendant"),
        "cb-opt-11",
      );

      // Every role="option" row has deterministic id and zero nested <button> descendants
      const rows = view.el.find(".cb-row");
      assert.equal(rows.length, 2);
      assert.equal(rows[0].id, "cb-opt-11");
      assert.equal(rows[1].id, "cb-opt-22");
      for (const r of rows) {
        assert.equal(r.getAttribute("role"), "option");
        assert.equal(
          r.find("BUTTON").length,
          0,
          "role=option must not contain focusable <button> descendants",
        );
      }

      // ArrowDown updates aria-activedescendant and aria-selected
      view.el.fire("keydown", keyEvent({ key: "ArrowDown" }));
      assert.equal(
        searchInput.getAttribute("aria-activedescendant"),
        "cb-opt-22",
      );
      assert.equal(rows[0].getAttribute("aria-selected"), "false");
      assert.equal(rows[1].getAttribute("aria-selected"), "true");

      // Sibling active-item toolbar is outside role="listbox" and wired with wireToolbar
      const toolbar = view.el.find(".cb-active-actions")[0];
      assert.ok(toolbar, "active-item toolbar must render");
      assert.equal(listbox.contains(toolbar), false);
      assert.equal(toolbar.getAttribute("role"), "toolbar");
      assert.equal(toolbar.getAttribute("aria-orientation"), "horizontal");
      const [pinBtn, plainPasteBtn, previewBtn, delBtn] =
        toolbar.find("BUTTON");
      assert.equal(pinBtn.getAttribute("tabindex"), "0");
      assert.equal(plainPasteBtn.getAttribute("tabindex"), "-1");
      assert.equal(previewBtn.getAttribute("tabindex"), "-1");
      assert.equal(delBtn.getAttribute("tabindex"), "-1");

      pinBtn.focus();
      toolbar.fire("keydown", { key: "ArrowRight", bubbles: true });
      assert.equal(document.activeElement, plainPasteBtn);
      assert.equal(plainPasteBtn.getAttribute("tabindex"), "0");

      // Toolbar buttons act on the active item (id 22)
      pinBtn.fire("click");
      await flush();
      assert.ok(
        calls.some(
          ([c, a]) => c === "clipboard_pin" && a.id === 22 && a.pinned === true,
        ),
      );

      // Empty state: status renders outside listbox, listbox is hidden, aria-activedescendant cleared
      mode = "empty";
      delBtn.fire("click");
      await flush();
      const emptyBanner = view.el.find(".cb-empty")[0];
      assert.ok(emptyBanner);
      assert.equal(emptyBanner.getAttribute("role"), "status");
      assert.equal(listbox.contains(emptyBanner), false);
      assert.equal(listbox.hidden, true);
      assert.equal(searchInput.getAttribute("aria-expanded"), "false");
      assert.equal(searchInput.getAttribute("aria-activedescendant"), null);
      assert.equal(toolbar.hidden, true);

      // Error state: role="alert" renders outside listbox, listbox stays hidden
      mode = "error";
      searchInput.value = "x";
      searchInput.fire("input");
      await new Promise((r) => setTimeout(r, 120));
      await flush();
      const errBanner = view.el.find(".cb-error")[0];
      assert.ok(errBanner);
      assert.equal(errBanner.getAttribute("role"), "alert");
      assert.equal(listbox.contains(errBanner), false);
      assert.equal(listbox.hidden, true);
      assert.equal(searchInput.getAttribute("aria-activedescendant"), null);
    },
  );
});

test("buildOcrView exibe erro de cópia quando ok=true e error preenchido e permite tentar novamente", async () => {
  await withInvoke(
    (cmd) => {
      if (cmd === "ocr_copy") return true;
      return null;
    },
    async () => {
      const { actions } = makeActions();
      const view = buildOcrView(actions);
      const errMsg = "Li o texto, mas não consegui copiar. Use o botão Copiar.";
      State.ocrResult = { ok: true, text: "nota fiscal 123", error: errMsg };
      view.sync();

      const note = view.el.find(".cb-note")[0];
      assert.equal(note.textContent, errMsg);
      assert.ok(note.classList.contains("cb-note-warn"));

      const copyBtn = view.el
        .find("BUTTON")
        .find((b) => b.textContent === "Copiar");
      assert.equal(copyBtn.style.display, "");
      copyBtn.fire("click");
      await flush();

      assert.ok(
        calls.some(
          ([c, a]) => c === "ocr_copy" && a.text === "nota fiscal 123",
        ),
      );
      assert.equal(note.textContent, "Copiado");
      assert.ok(!note.classList.contains("cb-note-warn"));
    },
  );
});

test("clipboardKeyCommand libera ArrowDown, ArrowUp e Space na prévia mantendo Escape", () => {
  const baseKey = {
    code: "",
    ctrlKey: false,
    altKey: false,
    shiftKey: false,
    metaKey: false,
    isComposing: false,
  };
  const inPreviewCtx = {
    inSearch: false,
    searchHasText: false,
    isNonRowButton: false,
    inPreview: true,
  };
  assert.equal(
    clipboardKeyCommand({ ...baseKey, key: "ArrowDown" }, inPreviewCtx),
    null,
  );
  assert.equal(
    clipboardKeyCommand({ ...baseKey, key: "ArrowUp" }, inPreviewCtx),
    null,
  );
  assert.equal(
    clipboardKeyCommand({ ...baseKey, key: " ", code: "Space" }, inPreviewCtx),
    null,
  );
  assert.equal(
    clipboardKeyCommand(
      { ...baseKey, key: " ", code: "Space", shiftKey: true },
      inPreviewCtx,
    ),
    null,
  );
  assert.deepEqual(
    clipboardKeyCommand({ ...baseKey, key: "Escape" }, inPreviewCtx),
    { kind: "escape" },
  );
});

test(".cb-preview-body é focável, permite rolagem nativa com setas/Espaço e fecha no Escape restaurando o foco", async () => {
  const longText = Array.from({ length: 12 }, (_, i) => `linha ${i + 1}`).join(
    "\n",
  );
  await withInvoke(
    (cmd, args) => {
      if (cmd === "clipboard_search") {
        return {
          enabled: true,
          totalMatches: 2,
          totalItems: 2,
          pinnedCount: 0,
          items: [
            {
              id: 1,
              kind: "text",
              preview: "linha 1",
              snippet: "linha 1",
              chars: longText.length,
              lines: 12,
              thumb: "",
              width: 0,
              height: 0,
              pinned: false,
              atMs: NOW - 30_000,
            },
            {
              id: 2,
              kind: "text",
              preview: "segundo item",
              snippet: "segundo item",
              chars: 12,
              lines: 1,
              thumb: "",
              width: 0,
              height: 0,
              pinned: false,
              atMs: NOW - 60_000,
            },
          ],
        };
      }
      if (cmd === "clipboard_get_item") {
        return {
          id: args.id,
          kind: "text",
          text: longText,
          chars: longText.length,
          lines: 12,
          thumb: "",
          width: 0,
          height: 0,
          pinned: false,
          atMs: NOW - 30_000,
        };
      }
      return null;
    },
    async () => {
      const { actions, events } = makeActions();
      const view = buildClipboardView(actions);
      view.sync();
      await flush();

      const previewBody = view.el.querySelector(".cb-preview-body");
      assert.ok(previewBody);
      assert.equal(previewBody.getAttribute("tabindex"), "0");
      assert.equal(previewBody.getAttribute("role"), "region");
      assert.equal(previewBody.getAttribute("aria-label"), "Prévia do item");

      // Abre a prévia com Space fora da busca e da prévia
      view.el.fire("keydown", keyEvent({ key: " ", code: "Space" }));
      await flush();

      const previewPanel = view.el.querySelector(".cb-preview");
      assert.equal(previewPanel.style.display, "");

      // Move foco para .cb-preview-body
      previewBody.focus();
      assert.equal(document.activeElement, previewBody);

      // ArrowDown, ArrowUp e Space não chamam preventDefault nem mudam a seleção
      for (const init of [
        { key: "ArrowDown" },
        { key: "ArrowUp" },
        { key: " ", code: "Space" },
      ]) {
        const ev = keyEvent({ ...init, target: previewBody });
        view.el.fire("keydown", ev);
        assert.equal(
          ev.prevented,
          false,
          `${init.key} não deve chamar preventDefault dentro da prévia`,
        );
      }
      const rowsBeforeEsc = view.el.find(".cb-row");
      assert.equal(rowsBeforeEsc[0].getAttribute("aria-selected"), "true");
      assert.equal(rowsBeforeEsc[1].getAttribute("aria-selected"), "false");
      assert.equal(previewPanel.style.display, "");

      // Escape fecha a prévia, restaura o foco para o combobox mantendo o item ativo e não colapsa a ilha
      const escEv = keyEvent({ key: "Escape", target: previewBody });
      view.el.fire("keydown", escEv);
      assert.equal(escEv.prevented, true);
      assert.equal(previewPanel.style.display, "none");
      assert.equal(events.filter(([e]) => e === "collapse").length, 0);
      const searchInput = view.el.querySelector(".cb-search-input");
      assert.equal(document.activeElement, searchInput);
      assert.equal(
        searchInput.getAttribute("aria-activedescendant"),
        "cb-opt-1",
      );
    },
  );
});

test("clipboardKeyCommand reconhece Ctrl+Shift+Enter (pastePlain) e Ctrl+Z (undo)", () => {
  const baseKey = {
    ctrlKey: false,
    altKey: false,
    shiftKey: false,
    metaKey: false,
    isComposing: false,
  };
  const ctx = {
    inSearch: true,
    searchHasText: false,
    isNonRowButton: false,
    inPreview: false,
  };
  assert.deepEqual(
    clipboardKeyCommand(
      { ...baseKey, key: "Enter", ctrlKey: true, shiftKey: true },
      ctx,
    ),
    { kind: "pastePlain" },
  );
  assert.deepEqual(
    clipboardKeyCommand({ ...baseKey, key: "z", ctrlKey: true }, ctx),
    { kind: "undo" },
  );
  // While editing non-empty search text, Ctrl+Z belongs to the text input.
  assert.equal(
    clipboardKeyCommand(
      { ...baseKey, key: "z", ctrlKey: true },
      { ...ctx, searchHasText: true },
    ),
    null,
  );
});

test("Ilha suporta colar sem formatação, prévia de imagem em resolução completa e desfazer exclusão", async () => {
  const FULL_PNG_URL = "data:image/png;base64,FULLRESPNGDATA==";
  const THUMB_URL = "data:image/png;base64,THUMB96==";
  const items = [
    {
      id: 10,
      kind: "text",
      preview: "Texto formatado do navegador",
      snippet: "Texto formatado do navegador",
      chars: 28,
      lines: 1,
      thumb: "",
      width: 0,
      height: 0,
      pinned: false,
      atMs: NOW - 10_000,
      sourceApp: "Chrome",
      sourceAppId: "chrome",
      files: [],
      persisted: true,
    },
    {
      id: 11,
      kind: "image",
      preview: "",
      snippet: "",
      chars: 0,
      lines: 0,
      thumb: THUMB_URL,
      width: 1280,
      height: 720,
      pinned: true,
      atMs: NOW - 20_000,
      sourceApp: "Figma",
      sourceAppId: "figma",
      files: [],
      persisted: true,
    },
  ];
  let deleted = null;

  await withInvoke(
    (cmd, args) => {
      if (cmd === "clipboard_search") {
        return {
          enabled: true,
          totalMatches: items.length,
          totalItems: items.length,
          pinnedCount: items.filter((i) => i.pinned).length,
          maxItems: 50,
          items: [...items],
        };
      }
      if (cmd === "clipboard_paste") {
        return { copied: true, pasted: true, reason: "pasted" };
      }
      if (cmd === "clipboard_get_item") {
        const hit = items.find((i) => i.id === args.id);
        return hit
          ? { ...hit, text: hit.preview, lines: hit.lines ?? 0 }
          : null;
      }
      if (cmd === "clipboard_get_image") {
        return args.id === 11 ? FULL_PNG_URL : null;
      }
      if (cmd === "clipboard_delete") {
        const idx = items.findIndex((i) => i.id === args.id);
        if (idx < 0) return false;
        [deleted] = items.splice(idx, 1);
        return true;
      }
      if (cmd === "clipboard_undo_delete") {
        if (!deleted) return false;
        items.unshift(deleted);
        deleted = null;
        return true;
      }
      return null;
    },
    async () => {
      const { actions } = makeActions();
      const view = buildClipboardView(actions);
      view.sync();
      await flush();

      // 1. Plain-text paste via button and Ctrl+Shift+Enter calls clipboard_paste with shift: true.
      const plainBtn = view.el.querySelector(".cb-plain-paste-btn");
      assert.ok(plainBtn, "plain-paste button must render");
      assert.equal(plainBtn.disabled, false);
      plainBtn.fire("click");
      await flush();
      assert.ok(
        calls.some(
          ([c, a]) =>
            c === "clipboard_paste" && a.id === 10 && a.shift === true,
        ),
        "plain-paste button must call clipboard_paste with shift: true",
      );

      resetCalls();
      view.el.fire(
        "keydown",
        keyEvent({ key: "Enter", ctrlKey: true, shiftKey: true }),
      );
      await flush();
      assert.ok(
        calls.some(
          ([c, a]) =>
            c === "clipboard_paste" && a.id === 10 && a.shift === true,
        ),
        "Ctrl+Shift+Enter must call clipboard_paste with shift: true",
      );

      // 2. Selecting image hides/disables plain-paste and preview fetches full-res PNG via clipboard_get_image.
      view.el.fire("keydown", keyEvent({ key: "ArrowDown" }));
      assert.equal(plainBtn.disabled, true);
      assert.equal(plainBtn.hidden, true);

      const previewBtn = view.el
        .querySelector(".cb-active-actions")
        .find("BUTTON")
        .find((b) => b.getAttribute("aria-label") === "Prévia completa");
      previewBtn.fire("click");
      await flush();
      await flush();

      assert.ok(
        calls.some(([c, a]) => c === "clipboard_get_image" && a.id === 11),
        "image preview must fetch full PNG via clipboard_get_image",
      );
      const previewPanel = view.el.querySelector(".cb-preview");
      assert.equal(previewPanel.classList.contains("cb-preview-image"), true);
      const imgEl = view.el.querySelector(".cb-preview-img");
      assert.ok(imgEl, "preview image element must render");
      assert.equal(imgEl.getAttribute("src"), FULL_PNG_URL);

      // 3. Deleting an item displays inline undo banner and Ctrl+Z restores it via clipboard_undo_delete.
      view.el.fire("keydown", keyEvent({ key: "Delete" }));
      await flush();
      const undoBanner = view.el.querySelector(".cb-undo-banner");
      assert.ok(undoBanner, "undo banner must exist");
      assert.equal(undoBanner.hidden, false);
      assert.equal(items.length, 1);

      view.el.fire("keydown", keyEvent({ key: "z", ctrlKey: true }));
      await flush();
      assert.ok(
        calls.some(([c]) => c === "clipboard_undo_delete"),
        "Ctrl+Z must invoke clipboard_undo_delete",
      );
      assert.equal(undoBanner.hidden, true);
      assert.equal(items.length, 2);
      assert.equal(items[0].id, 11);
      assert.equal(items[0].pinned, true);
    },
  );
});
