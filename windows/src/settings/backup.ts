// Ajustes → Geral → Backup: "Fazer backup das configurações" e "Restaurar backup…". Tudo por cliques: o
// seletor de arquivos do sistema abre no Rust, a tela só mostra o que vai mudar e o botão "Restaurar".

import { alertBanner, statusBanner } from "../core/live-region";
import { h, clear } from "../views/dom";
import {
  BackupBridge,
  NOT_INCLUDED,
  madeLine,
  previewView,
  restoredLine,
  type BackupPreview,
} from "../core/backup";

export function backupRows(): HTMLElement[] {
  const make = h("button", {
    text: "Fazer backup das configurações",
  }) as HTMLButtonElement;
  const restore = h("button", {
    text: "Restaurar backup…",
  }) as HTMLButtonElement;
  const body = h("div", { class: "stack-8 stack-min" });

  let busy = false;
  let previewRestoreBtn: HTMLButtonElement | null = null;
  let previewCancelBtn: HTMLButtonElement | null = null;
  const lock = (on: boolean) => {
    busy = on;
    make.disabled = on;
    restore.disabled = on;
    if (previewRestoreBtn) {
      previewRestoreBtn.disabled = on;
      if (on) previewRestoreBtn.setAttribute("aria-busy", "true");
      else previewRestoreBtn.removeAttribute("aria-busy");
    }
    if (previewCancelBtn) {
      previewCancelBtn.disabled = on;
    }
  };

  function say(kind: "ok" | "err" | "warn", text: string) {
    clear(body);
    body.append(
      kind === "err"
        ? alertBanner({ class: `notice ${kind}`, text })
        : statusBanner({ class: `notice ${kind}`, text }),
    );
  }

  async function doMake() {
    if (busy) return;
    lock(true);
    const r = await BackupBridge.criar();
    lock(false);
    if (!r.ok) return say("err", r.error);
    if (r.value) say("ok", madeLine(r.value));
    else clear(body); // cancelou o seletor
  }

  function showPreview(p: BackupPreview) {
    const view = previewView(p);
    clear(body);
    body.append(h("div", { text: view.header }));
    body.append(
      h(
        "ul",
        { class: "backup-list" },
        ...view.lines.map((l) => h("li", { text: l })),
      ),
    );
    if (view.note)
      body.append(statusBanner({ class: "notice warn", text: view.note }));
    const row = h("div", { class: "row-gap-8" });
    previewRestoreBtn = null;
    previewCancelBtn = null;
    if (view.canRestore) {
      body.append(
        h("div", {
          class: "hint",
          text: "Antes de gravar, o Lumen guarda uma cópia datada do que há agora.",
        }),
      );
      previewRestoreBtn = h("button", {
        class: "primary",
        text: "Restaurar",
        onclick: () => void doRestore(),
      }) as HTMLButtonElement;
      row.append(previewRestoreBtn);
    }
    previewCancelBtn = h("button", {
      text: view.canRestore ? "Desistir" : "Fechar",
      onclick: () => void doCancel(),
    }) as HTMLButtonElement;
    row.append(previewCancelBtn);
    body.append(row);
  }

  async function doOpen() {
    if (busy) return;
    lock(true);
    try {
      const r = await BackupBridge.abrir();
      if (!r.ok) return say("err", r.error);
      if (r.value) showPreview(r.value);
      else clear(body);
    } finally {
      lock(false);
    }
  }

  async function doCancel() {
    if (busy) return;
    lock(true);
    try {
      await BackupBridge.cancelar();
      previewRestoreBtn = null;
      previewCancelBtn = null;
      clear(body);
    } finally {
      lock(false);
    }
  }

  async function doRestore() {
    if (busy) return;
    lock(true);
    try {
      const r = await BackupBridge.restaurar();
      if (!r.ok) return say("err", r.error);
      previewRestoreBtn = null;
      previewCancelBtn = null;
      clear(body);
      body.append(
        statusBanner({
          class: "notice ok",
          text: restoredLine(r.value),
        }),
      );
    } finally {
      lock(false);
    }
  }

  make.addEventListener("click", () => void doMake());
  restore.addEventListener("click", () => void doOpen());

  return [
    h("div", { class: "row" }, h("label", { text: "Backup" }), make, restore),
    h(
      "div",
      { class: "row" },
      h("label", {}),
      h(
        "div",
        { class: "stack-2" },
        ...NOT_INCLUDED.map((line) => h("span", { class: "hint", text: line })),
      ),
    ),
    h("div", { class: "row" }, h("label", {}), body),
  ];
}
