import assert from "node:assert/strict";
import test from "node:test";
import { installFakeDom } from "./fakedom.mjs";

installFakeDom();
if (typeof window !== "undefined" && !window.addEventListener) {
  window.addEventListener = () => {};
  window.removeEventListener = () => {};
}
if (!document.addEventListener) {
  document.addEventListener = () => {};
  document.removeEventListener = () => {};
}

const internals = {
  invoke: async () => null,
  transformCallback: () => 0,
};
globalThis.window.__TAURI_INTERNALS__ = internals;

const { guardAsyncButton, wireDestructiveAction } = await import(
  "../src/settings/parts.ts"
);
const { backupRows } = await import("../src/settings/backup.ts");
const { avisosWindowsSection } = await import(
  "../src/settings/avisos-windows.ts"
);
const { whatsappPessoalSection } = await import(
  "../src/settings/whatsapp-pessoal.ts"
);
const { h } = await import("../src/views/dom.ts");

const flush = () => new Promise((r) => setTimeout(r, 15));

function deferred() {
  let resolve;
  let reject;
  const promise = new Promise((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

test("guardAsyncButton blocks rapid double-clicks and cleans up aria-busy in finally", async () => {
  const btn = h("button", { text: "Salvar" });
  document.body.append(btn);
  const d = deferred();
  let calls = 0;
  const handler = guardAsyncButton(btn, async () => {
    calls += 1;
    await d.promise;
  });

  const p1 = handler();
  const p2 = handler();
  await p2;
  assert.equal(calls, 1, "ignores overlapping second click");
  assert.equal(btn.disabled, true);
  assert.equal(btn.getAttribute("aria-busy"), "true");

  d.reject(new Error("boom"));
  await assert.rejects(p1, /boom/);

  assert.equal(btn.disabled, false, "re-enables button after error");
  assert.equal(btn.getAttribute("aria-busy"), null, "clears aria-busy");
  btn.remove();
});

test("wireDestructiveAction requires inline confirmation, supports Escape cancel, and guards confirm", async () => {
  const host = h("div", {});
  const btn = h("button", { class: "danger", text: "Apagar" });
  document.body.append(btn, host);

  let confirmed = 0;
  const d = deferred();
  wireDestructiveAction(btn, {
    host,
    message: "Apagar definitivamente?",
    confirmLabel: "Apagar",
    onConfirm: async () => {
      confirmed += 1;
      await d.promise;
    },
  });

  // First click opens confirmation without running action
  btn.focus();
  btn.fire("click");
  assert.equal(confirmed, 0);
  const banner = host.querySelector(".hub-confirm-banner");
  assert.ok(banner, "renders inline confirmation banner");

  // Escape cancels and restores focus to trigger
  banner.fire("keydown", { key: "Escape" });
  assert.equal(confirmed, 0);
  assert.equal(host.querySelector(".hub-confirm-banner"), null);
  assert.equal(document.activeElement, btn);

  // Open again and confirm
  btn.fire("click");
  const confirmBtn = host
    .querySelector(".hub-confirm-banner")
    ?.find("button")
    .find((b) => b.classList.contains("danger"));
  assert.ok(confirmBtn);
  confirmBtn.fire("click");
  assert.equal(confirmed, 1);
  assert.equal(btn.disabled, true);
  assert.equal(btn.getAttribute("aria-busy"), "true");

  d.resolve();
  await flush();
  assert.equal(btn.disabled, false);
  assert.equal(btn.getAttribute("aria-busy"), null);
  btn.remove();
  host.remove();
});

test("backupSection disables preview Restaurar/Desistir during restore and ignores Desistir", async () => {
  const restoreDeferred = deferred();
  const calls = [];
  internals.invoke = async (cmd) => {
    calls.push(cmd);
    if (cmd === "backup_abrir") {
      return {
        createdAt: "2026-01-01 12:00",
        version: "0.9.4",
        note: null,
        items: [
          {
            file: "settings.json",
            label: "Preferências",
            state: "changes",
            bytes: 120,
          },
        ],
      };
    }
    if (cmd === "backup_restaurar") {
      return restoreDeferred.promise;
    }
    return null;
  };

  const section = h("section", {}, ...backupRows());
  document.body.append(section);

  const openBtn = section
    .find("button")
    .find((b) => /Restaurar backup/i.test(b.textContent ?? ""));
  assert.ok(openBtn);
  openBtn.fire("click");
  await flush();

  const restoreBtn = section
    .find("button")
    .find((b) => b.textContent === "Restaurar");
  const cancelBtn = section
    .find("button")
    .find((b) => b.textContent === "Desistir");
  assert.ok(restoreBtn && cancelBtn);

  restoreBtn.fire("click");
  assert.equal(restoreBtn.disabled, true, "disables Restaurar while busy");
  assert.equal(cancelBtn.disabled, true, "disables Desistir while busy");

  // Attempting to cancel while restore is in flight must not invoke backup_cancelar
  cancelBtn.fire("click");
  await flush();
  assert.equal(calls.includes("backup_cancelar"), false);

  restoreDeferred.resolve({ ok: true });
  await flush();
  section.remove();
});

test("avisosWindowsSection surfaces request-access errors and rolls back failed app toggles", async () => {
  internals.invoke = async (cmd) => {
    if (cmd === "avisos_windows_settings") {
      return {
        access: "unspecified",
        prefs: { enabled: true, skipCovered: false },
        apps: [{ id: "slack", name: "Slack", on: true, covered: false }],
      };
    }
    if (cmd === "avisos_windows_request_access") {
      throw new Error("Acesso negado pelo sistema");
    }
    if (cmd === "avisos_windows_set_app") {
      throw new Error("Falha ao gravar preferência");
    }
    if (cmd === "plugin:event|listen") return 1;
    return null;
  };

  const section = avisosWindowsSection({
    toggle: (on, onChange) => {
      const el = h("button", {
        class: on ? "switch on" : "switch",
        role: "switch",
        "aria-checked": String(on),
      });
      el.addEventListener("click", () => {
        const next = !el.classList.contains("on");
        el.classList.toggle("on", next);
        el.setAttribute("aria-checked", String(next));
        onChange(next);
      });
      return el;
    },
  });
  document.body.append(section);
  await flush();

  const allowBtn = section
    .find("button")
    .find((b) => /Permitir|Allow/i.test(b.textContent ?? ""));
  assert.ok(allowBtn, "renders allow button when not permitted");
  allowBtn.fire("click");
  await flush();
  assert.ok(
    section.querySelector('[role="alert"]'),
    "shows error alert on requestAccess rejection",
  );
  assert.equal(allowBtn.disabled, false);

  // Now render permitted state with an app toggle and fail avisos_windows_set_app
  internals.invoke = async (cmd) => {
    if (cmd === "avisos_windows_settings") {
      return {
        access: "allowed",
        prefs: { enabled: true, skipCovered: false },
        apps: [{ id: "slack", name: "Slack", on: true, covered: false }],
      };
    }
    if (cmd === "avisos_windows_set_app") {
      throw new Error("Falha ao gravar preferência");
    }
    if (cmd === "plugin:event|listen") return 1;
    return null;
  };
  const section2 = avisosWindowsSection({
    toggle: (on, onChange) => {
      const el = h("button", {
        class: on ? "switch on" : "switch",
        role: "switch",
        "aria-checked": String(on),
      });
      el.addEventListener("click", () => {
        const next = !el.classList.contains("on");
        el.classList.toggle("on", next);
        el.setAttribute("aria-checked", String(next));
        onChange(next);
      });
      return el;
    },
  });
  document.body.append(section2);
  await flush();

  const switches = section2.querySelectorAll('[role="switch"]');
  const appSwitch = switches[switches.length - 1];
  assert.ok(appSwitch);
  assert.equal(appSwitch.getAttribute("aria-checked"), "true");
  appSwitch.fire("click");
  await flush();

  assert.equal(
    appSwitch.getAttribute("aria-checked"),
    "true",
    "rolls back switch state when avisos_windows_set_app rejects",
  );
  assert.ok(
    section2.querySelector('[role="alert"]'),
    "shows error alert on failed app toggle",
  );
  section.remove();
  section2.remove();
});

test("whatsappPessoalSection shows errorState on initial load failure and retries", async () => {
  let attempts = 0;
  internals.invoke = async (cmd) => {
    if (cmd === "pessoal_settings") {
      attempts += 1;
      throw new Error("ponte indisponível");
    }
    if (cmd === "plugin:event|listen") return 1;
    return null;
  };

  const section = whatsappPessoalSection({
    toggle: (on) => h("button", { role: "switch", "aria-checked": String(on) }),
  });
  document.body.append(section);
  await flush();

  assert.equal(attempts, 1);
  const retryBtn = section
    .find("button")
    .find((b) => /Tentar de novo/i.test(b.textContent ?? ""));
  assert.ok(retryBtn, "renders errorState with retry button");

  retryBtn.fire("click");
  await flush();
  assert.equal(attempts, 2, "retry button re-invokes pessoal_settings");
  section.remove();
});
