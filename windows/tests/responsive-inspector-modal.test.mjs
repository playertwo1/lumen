import assert from "node:assert/strict";
import { test } from "node:test";
import { installFakeDom } from "./fakedom.mjs";

installFakeDom();

const {
  DEFAULT_INSPECTOR_MODAL_MEDIA_QUERY,
  collectAncestorInertTargets,
  createResponsiveInspectorModal,
} = await import("../src/hub/responsive-inspector-modal.ts");

function installMatchMediaMock(
  initialMatches,
  expectedQuery = DEFAULT_INSPECTOR_MODAL_MEDIA_QUERY,
) {
  const prevMatchMedia = window.matchMedia;
  const listeners = [];
  const seenQueries = [];
  let matches = initialMatches;

  window.matchMedia = (query) => {
    seenQueries.push(query);
    const isTarget = query === expectedQuery;
    return {
      get matches() {
        return isTarget ? matches : false;
      },
      media: query,
      addEventListener(type, fn) {
        if (isTarget && type === "change") listeners.push(fn);
      },
      removeEventListener(type, fn) {
        if (isTarget && type === "change") {
          const idx = listeners.indexOf(fn);
          if (idx !== -1) listeners.splice(idx, 1);
        }
      },
    };
  };

  return {
    listeners,
    seenQueries,
    setMatches(next) {
      matches = next;
      for (const fn of [...listeners]) {
        fn({ matches: next, media: expectedQuery });
      }
    },
    restore() {
      window.matchMedia = prevMatchMedia;
    },
  };
}

function buildHubTree() {
  const shell = document.createElement("div");
  shell.className = "hub";
  const skipLink = document.createElement("a");
  skipLink.className = "hub-skip-link";
  const sidebar = document.createElement("div");
  sidebar.className = "hub-drawer-dialog";
  const mainPanel = document.createElement("main");
  const topbar = document.createElement("header");
  topbar.className = "hub-topbar";
  const scroll = document.createElement("div");
  scroll.className = "hub-scroll";

  const pageRoot = document.createElement("div");
  const pageHeader = document.createElement("header");
  const mainCol = document.createElement("div");
  const outsideBtn = document.createElement("button");
  outsideBtn.textContent = "Outside";
  mainCol.append(outsideBtn);

  const inspector = document.createElement("aside");
  inspector.setAttribute("role", "region");
  inspector.hidden = true;
  const firstInput = document.createElement("input");
  const secondBtn = document.createElement("button");
  secondBtn.textContent = "Cancel";
  inspector.append(firstInput, secondBtn);

  pageRoot.append(pageHeader, mainCol, inspector);
  scroll.append(pageRoot);
  mainPanel.append(topbar, scroll);
  shell.append(skipLink, sidebar, mainPanel);

  const liveRegion = document.createElement("div");
  liveRegion.setAttribute("data-live-region", "polite");
  const toastHost = document.createElement("div");
  toastHost.setAttribute("data-live-region", "assertive");
  const externalSibling = document.createElement("div");

  document.body.append(shell, liveRegion, toastHost, externalSibling);

  return {
    shell,
    skipLink,
    sidebar,
    topbar,
    pageRoot,
    pageHeader,
    mainCol,
    outsideBtn,
    inspector,
    firstInput,
    secondBtn,
    liveRegion,
    toastHost,
    externalSibling,
    cleanup() {
      document.body.childNodes = document.body.childNodes.filter(
        (n) =>
          n !== shell &&
          n !== liveRegion &&
          n !== toastHost &&
          n !== externalSibling,
      );
    },
  };
}

test("collectAncestorInertTargets percorre ancestrais até document.body e exclui [data-live-region]", () => {
  const tree = buildHubTree();
  try {
    const targets = collectAncestorInertTargets(tree.pageRoot, [
      tree.mainCol,
      null,
      tree.pageHeader,
      undefined,
    ]);

    assert.deepEqual(targets, [
      tree.mainCol,
      tree.pageHeader,
      tree.topbar,
      tree.skipLink,
      tree.sidebar,
      tree.externalSibling,
    ]);
    assert.equal(targets.includes(tree.liveRegion), false);
    assert.equal(targets.includes(tree.toastHost), false);
  } finally {
    tree.cleanup();
  }
});

test("transições estreito/largo ativam e desativam modal, preservam foco interno e respeitam Escape", () => {
  const tree = buildHubTree();
  const mq = installMatchMediaMock(true);
  let open = false;
  let escapeCalls = 0;
  let allowEscape = false;

  try {
    const modal = createResponsiveInspectorModal({
      container: tree.inspector,
      pageRoot: tree.pageRoot,
      baseInertTargets: [tree.mainCol, tree.pageHeader],
      label: "Inspector dialog",
      isOpen: () => open,
      getInitialFocus: () => tree.firstInput,
      shouldHandleEscape: () => allowEscape,
      onEscape: () => {
        escapeCalls += 1;
      },
    });

    assert.deepEqual(mq.seenQueries, ["(max-width: 980px)"]);
    assert.equal(mq.listeners.length, 1);
    assert.equal(modal.isActive(), false);

    // Abrir no modo estreito ativa modal dialog, isola fundo e foca o primeiro campo.
    open = true;
    tree.inspector.hidden = false;
    modal.sync(true);

    assert.equal(modal.isActive(), true);
    assert.equal(tree.inspector.getAttribute("role"), "dialog");
    assert.equal(tree.inspector.getAttribute("aria-modal"), "true");
    assert.equal(tree.inspector.getAttribute("aria-label"), "Inspector dialog");
    assert.equal(document.activeElement, tree.firstInput);

    for (const target of [
      tree.mainCol,
      tree.pageHeader,
      tree.topbar,
      tree.skipLink,
      tree.sidebar,
      tree.externalSibling,
    ]) {
      assert.equal(target.hasAttribute("inert"), true);
      assert.equal(target.getAttribute("aria-hidden"), "true");
    }
    assert.equal(tree.liveRegion.hasAttribute("inert"), false);
    assert.equal(tree.toastHost.hasAttribute("inert"), false);

    // sync(false) com modal ativo preserva foco no segundo controle dentro do inspetor.
    tree.secondBtn.focus();
    assert.equal(document.activeElement, tree.secondBtn);
    modal.sync(false);
    assert.equal(document.activeElement, tree.secondBtn);

    // shouldHandleEscape bloqueia Escape quando falso e libera quando verdadeiro.
    tree.secondBtn.fire("keydown", { key: "Escape" });
    assert.equal(escapeCalls, 0);
    allowEscape = true;
    tree.secondBtn.fire("keydown", { key: "Escape" });
    assert.equal(escapeCalls, 1);

    // Resize estreito -> largo desativa modal, restaura role="region" e limpa inert.
    mq.setMatches(false);
    assert.equal(modal.isActive(), false);
    assert.equal(tree.inspector.getAttribute("role"), "region");
    assert.equal(tree.inspector.getAttribute("aria-modal"), null);
    for (const target of [
      tree.mainCol,
      tree.pageHeader,
      tree.topbar,
      tree.skipLink,
      tree.sidebar,
      tree.externalSibling,
    ]) {
      assert.equal(target.hasAttribute("inert"), false);
      assert.equal(target.getAttribute("aria-hidden"), null);
    }

    // Resize largo -> estreito com foco fora traz o foco para dentro do inspetor.
    tree.outsideBtn.focus();
    assert.equal(document.activeElement, tree.outsideBtn);
    mq.setMatches(true);
    assert.equal(modal.isActive(), true);
    assert.equal(document.activeElement, tree.firstInput);

    // Resize largo -> estreito com foco já dentro preserva o elemento focado.
    mq.setMatches(false);
    tree.secondBtn.focus();
    assert.equal(document.activeElement, tree.secondBtn);
    mq.setMatches(true);
    assert.equal(modal.isActive(), true);
    assert.equal(document.activeElement, tree.secondBtn);

    // dispose() remove listener de matchMedia, desativa modal e limpa inert.
    modal.dispose();
    assert.equal(mq.listeners.length, 0);
    assert.equal(modal.isActive(), false);
    assert.equal(tree.inspector.getAttribute("role"), "region");
    assert.equal(tree.inspector.getAttribute("aria-modal"), null);
    assert.equal(tree.mainCol.hasAttribute("inert"), false);
  } finally {
    mq.restore();
    tree.cleanup();
  }
});

test("suporta mediaQuery customizada, isInsideInspector customizado e foco no modo largo", () => {
  const tree = buildHubTree();
  const mq = installMatchMediaMock(false, "(max-width: 720px)");
  const externalControl = document.createElement("button");
  tree.pageRoot.append(externalControl);
  let open = true;
  tree.inspector.hidden = false;

  try {
    const modal = createResponsiveInspectorModal({
      container: tree.inspector,
      pageRoot: tree.pageRoot,
      baseInertTargets: [tree.mainCol],
      label: "Custom breakpoint inspector",
      mediaQuery: "(max-width: 720px)",
      isOpen: () => open,
      getInitialFocus: () => tree.firstInput,
      onEscape: () => {
        open = false;
      },
      isInsideInspector: (el) => el === externalControl,
    });

    assert.deepEqual(mq.seenQueries, ["(max-width: 720px)"]);

    // No modo largo, sync(true) foca o primeiro campo sem ativar modal.
    modal.sync(true);
    assert.equal(modal.isActive(), false);
    assert.equal(document.activeElement, tree.firstInput);

    // Ao entrar no modo estreito com foco reconhecido pelo isInsideInspector customizado, preserva foco.
    externalControl.focus();
    mq.setMatches(true);
    assert.equal(modal.isActive(), true);
    assert.equal(document.activeElement, externalControl);

    modal.dispose();
    assert.equal(mq.listeners.length, 0);
  } finally {
    mq.restore();
    tree.cleanup();
  }
});
