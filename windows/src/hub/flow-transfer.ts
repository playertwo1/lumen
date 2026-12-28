// Shared Import/Export header buttons and inline CSV/JSON import preview card
// for Flow asset pages (Dictionary, Snippets, Styles).

import { redrawPreservingFocus } from "../views/a11y";
import { h } from "../views/dom";
import { t } from "../i18n/runtime";
import { liveBannerSlot } from "../core/live-region";
import {
  FlowBridge,
  type ConflictResolution,
  type FlowAssetKind,
  type FlowImportPreview,
} from "../core/flow";
import {
  createPageSave,
  undoBanner,
  type PageSaveHandle,
  type PageSaveWriter,
  type UndoBanner,
} from "./save";
import type { HubContext } from "./shell";
import { button, icon } from "./ui";

export interface AssetTransferOptions {
  kind: FlowAssetKind;
  write: (fn: () => Promise<void>) => Promise<"saved" | "failed" | "pending">;
  onImported: () => Promise<void>;
  onNotice?: (message: string) => void;
  onBeforeAction?: () => void;
}

export interface AssetTransferControls {
  readonly buttons: HTMLElement[];
  readonly previewEl: HTMLElement;
  clearPreview(): void;
}

function actionButton(
  iconName: string,
  labelText: string,
  onclick: () => void,
): HTMLButtonElement {
  const btn = h("button", {
    type: "button",
    class: "hub-btn small hub-asset-btn",
    onclick,
  }) as HTMLButtonElement;
  btn.append(icon(iconName), h("span", { text: labelText }));
  return btn;
}

function plural(n: number, one: string, many: string): string {
  return n === 1 ? `1 ${one}` : `${n} ${many}`;
}

export function createAssetTransfer(
  opts: AssetTransferOptions,
): AssetTransferControls {
  const previewEl = h("div", { class: "hub-import-preview" });
  previewEl.hidden = true;

  let currentPreview: FlowImportPreview | null = null;
  let resolution: ConflictResolution = "skip";

  const clearPreview = (restoreFocus = false) => {
    const active = document.activeElement as Node | null;
    const hadFocus =
      restoreFocus || (active !== null && previewEl.contains(active));
    currentPreview = null;
    resolution = "skip";
    redrawPreservingFocus(
      previewEl,
      () => {
        previewEl.hidden = true;
      },
      { fallback: () => importBtn },
    );
    if (hadFocus && document.activeElement !== importBtn) {
      importBtn.focus?.();
    }
  };

  const renderPreview = () => {
    redrawPreservingFocus(
      previewEl,
      () => {
        const p = currentPreview;
        if (!p) {
          previewEl.hidden = true;
          return;
        }
        previewEl.hidden = false;

        const hasBundledModes =
          p.modesAdded !== undefined && p.stylesAdded !== undefined;
        const badges = h("div", { class: "hub-import-badges" });
        if (hasBundledModes) {
          badges.append(
            h("span", {
              class: "hub-import-badge is-new",
              text: plural(p.modesAdded ?? 0, "modo novo", "modos novos"),
            }),
            h("span", {
              class: "hub-import-badge is-new",
              text: plural(p.stylesAdded ?? 0, "estilo novo", "estilos novos"),
            }),
          );
          if (p.duplicates > 0) {
            badges.append(
              h("span", {
                class: "hub-import-badge is-dup",
                text: plural(p.duplicates, "duplicado", "duplicados"),
              }),
            );
          }
        } else {
          badges.append(
            h("span", {
              class: "hub-import-badge is-new",
              text: plural(p.added, "novo", "novos"),
            }),
            h("span", {
              class: "hub-import-badge is-dup",
              text: plural(p.duplicates, "duplicado", "duplicados"),
            }),
          );
        }
        badges.append(
          h("span", {
            class:
              p.collisions > 0
                ? "hub-import-badge is-conflict"
                : "hub-import-badge is-dup",
            text: plural(p.collisions, "conflito", "conflitos"),
          }),
        );
        if (p.invalid > 0) {
          badges.append(
            h("span", {
              class: "hub-import-badge is-invalid",
              text: plural(p.invalid, "inválido", "inválidos"),
            }),
          );
        }

        const head = h(
          "div",
          { class: "hub-import-head" },
          h(
            "div",
            { class: "hub-import-file" },
            icon("file"),
            h("span", { class: "hub-import-filename", text: p.fileName }),
          ),
          badges,
        );
        previewEl.append(head);

        if (hasBundledModes) {
          previewEl.append(
            h("p", {
              class: "hub-import-summary",
              text: "Os modos personalizados incluídos serão importados antes das associações de estilo por app.",
            }),
          );
        }

        if (p.issues.length > 0) {
          const issuesList = h("ul", { class: "hub-import-issues" });
          for (const issue of p.issues) {
            issuesList.append(h("li", { text: issue }));
          }
          previewEl.append(issuesList);
        }

        const skipBtn = h("button", {
          type: "button",
          class:
            resolution === "skip"
              ? "hub-import-seg-btn is-active"
              : "hub-import-seg-btn",
          "aria-pressed": String(resolution === "skip"),
          "data-focus-key": "import-conflict-skip",
          text: "Pular conflitos",
          onclick: () => {
            resolution = "skip";
            renderPreview();
          },
        }) as HTMLButtonElement;

        const overwriteBtn = h("button", {
          type: "button",
          class:
            resolution === "overwrite"
              ? "hub-import-seg-btn is-active"
              : "hub-import-seg-btn",
          "aria-pressed": String(resolution === "overwrite"),
          "data-focus-key": "import-conflict-overwrite",
          text: "Substituir",
          onclick: () => {
            resolution = "overwrite";
            renderPreview();
          },
        }) as HTMLButtonElement;

        const conflictGroup = h(
          "div",
          {
            class: "hub-import-seg",
            role: "group",
            "aria-label": "Resolução de conflitos",
          },
          skipBtn,
          overwriteBtn,
        );

        const canApply =
          p.added > 0 || (p.collisions > 0 && resolution === "overwrite");

        const cancelBtn = button(
          t("Cancel"),
          () => {
            clearPreview(true);
            void FlowBridge.cancelImport().catch(() => {});
          },
          "",
          true,
        );
        cancelBtn.setAttribute("data-focus-key", "import-preview-cancel");

        const applyBtn = button(
          "Aplicar importação",
          () => {
            const active = currentPreview;
            if (!active) return;
            opts.onBeforeAction?.();
            void opts.write(async () => {
              const applied = await FlowBridge.applyImport(
                opts.kind,
                resolution,
                active.previewId,
              );
              clearPreview();
              await opts.onImported();
              const parts: string[] = [];
              if (applied.added > 0)
                parts.push(plural(applied.added, "adicionado", "adicionados"));
              if (applied.overwritten > 0)
                parts.push(
                  plural(applied.overwritten, "substituído", "substituídos"),
                );
              if (applied.skipped > 0)
                parts.push(plural(applied.skipped, "ignorado", "ignorados"));
              const summary =
                parts.length > 0
                  ? `Importação concluída: ${parts.join(", ")}.`
                  : "Importação concluída sem alterações.";
              opts.onNotice?.(summary);
            });
          },
          "primary",
          true,
        );
        applyBtn.setAttribute("data-focus-key", "import-preview-apply");
        applyBtn.disabled = !canApply;

        const footer = h(
          "div",
          { class: "hub-import-footer" },
          conflictGroup,
          h("div", { class: "hub-import-actions" }, cancelBtn, applyBtn),
        );
        previewEl.append(footer);
      },
      { fallback: () => importBtn },
    );
  };

  const importBtn = actionButton("upload", "Importar", () => {
    opts.onBeforeAction?.();
    opts.onNotice?.("");
    void opts.write(async () => {
      const preview = await FlowBridge.previewImport(opts.kind);
      if (!preview) return;
      currentPreview = preview;
      resolution = "skip";
      renderPreview();
    });
  });

  const exportBtn = actionButton("download", "Exportar", () => {
    opts.onBeforeAction?.();
    opts.onNotice?.("");
    void opts.write(async () => {
      const result = await FlowBridge.exportAssets(opts.kind);
      if (!result) return;
      opts.onNotice?.(
        `Exportado em ${result.fileName} (${plural(result.count, "item", "itens")}).`,
      );
    });
  });

  return {
    buttons: [importBtn, exportBtn],
    previewEl,
    clearPreview,
  };
}

export interface FlowAssetChromeOptions {
  kind: FlowAssetKind;
  title: string;
  subtitle: string | null;
  onImported: () => Promise<void>;
  /** When false, caller mounts `transfer.previewEl` manually instead of appending to `page`. */
  appendPreview?: boolean;
}

export interface FlowAssetChrome {
  readonly write: PageSaveWriter;
  readonly showError: PageSaveHandle["showError"];
  readonly clearError: PageSaveHandle["clearError"];
  readonly undo: UndoBanner;
  readonly showNotice: (message: string) => void;
  readonly transfer: AssetTransferControls;
}

/**
 * Mounts shared Flow asset page chrome (hero, save error banner, undo banner,
 * status notice, and optional import preview) in exact DOM order.
 */
export function mountFlowAssetChrome(
  page: HTMLElement,
  ctx: HubContext,
  options: FlowAssetChromeOptions,
): FlowAssetChrome {
  const save = createPageSave(page);
  const undo = undoBanner(page, { append: false });
  const notice = liveBannerSlot({
    class: "hub-status-ok",
    hideWhenEmpty: true,
  });
  const showNotice = (msg: string) => {
    if (msg) notice.show(msg);
    else notice.clear();
  };
  const transfer = createAssetTransfer({
    kind: options.kind,
    write: save.write,
    onBeforeAction: () => undo.clear(),
    onNotice: showNotice,
    onImported: options.onImported,
  });
  page.append(
    ctx.hero(options.kind, options.title, options.subtitle, transfer.buttons),
    save.el,
    undo.el,
    notice.el,
  );
  if (options.appendPreview !== false) {
    page.append(transfer.previewEl);
  }
  return {
    write: save.write,
    showError: save.showError,
    clearError: save.clearError,
    undo,
    showNotice,
    transfer,
  };
}
