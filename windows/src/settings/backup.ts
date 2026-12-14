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
  const body = h("div", {
    style: "display:flex;flex-direction:column;gap:8px;min-width:0",
  });

  let busy = false;
  const lock = (on: boolean) => {
    busy = on;
    make.disabled = on;
    restore.disabled = on;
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
        { style: "margin:0;padding-left:18px" },
        ...view.lines.map((l) => h("li", { text: l })),
      ),
    );
    if (view.note)
      body.append(statusBanner({ class: "notice warn", text: view.note }));
    const row = h("div", { style: "display:flex;gap:8px;flex-wrap:wrap" });
    if (view.canRestore) {
      body.append(
        h("div", {
          class: "hint",
          text: "Antes de gravar, o Lumen guarda uma cópia datada do que há agora.",
        }),
      );
      row.append(
        h("button", {
          class: "primary",
          text: "Restaurar",
          onclick: () => void doRestore(),
        }),
      );
    }
    row.append(
      h("button", {
        text: view.canRestore ? "Desistir" : "Fechar",
        onclick: () => void doCancel(),
      }),
    );
    body.append(row);
  }

  async function doOpen() {
    if (busy) return;
    lock(true);
    const r = await BackupBridge.abrir();
    lock(false);
    if (!r.ok) return say("err", r.error);
    if (r.value) showPreview(r.value);
    else clear(body);
  }

  async function doCancel() {
    await BackupBridge.cancelar();
    clear(body);
  }

  async function doRestore() {
    if (busy) return;
    lock(true);
    const r = await BackupBridge.restaurar();
    lock(false);
    if (!r.ok) return say("err", r.error);
    clear(body);
    body.append(
      statusBanner({
        class: "notice ok",
        text: restoredLine(r.value),
      }),
    );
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
        { style: "display:flex;flex-direction:column;gap:2px" },
        ...NOT_INCLUDED.map((line) => h("span", { class: "hint", text: line })),
      ),
    ),
    h("div", { class: "row" }, h("label", {}), body),
  ];
}
