// Shared Import/Export header buttons and inline CSV/JSON import preview card
// for Flow asset pages (Dictionary, Snippets, Styles).

import { clear, h } from "../views/dom";
import { t } from "../i18n/i18n";
import {
  FlowBridge,
  type ConflictResolution,
  type FlowAssetKind,
  type FlowImportPreview,
} from "../core/flow";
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

  const clearPreview = () => {
    currentPreview = null;
    resolution = "skip";
    clear(previewEl);
    previewEl.hidden = true;
  };

  const renderPreview = () => {
    clear(previewEl);
    const p = currentPreview;
    if (!p) {
      previewEl.hidden = true;
      return;
    }
    previewEl.hidden = false;

    const badges = h(
      "div",
      { class: "hub-import-badges" },
      h("span", {
        class: "hub-import-badge is-new",
        text: plural(p.added, "novo", "novos"),
      }),
      h("span", {
        class: "hub-import-badge is-dup",
        text: plural(p.duplicates, "duplicado", "duplicados"),
      }),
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
        clearPreview();
        void FlowBridge.cancelImport().catch(() => {});
      },
      "",
      true,
    );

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
    applyBtn.disabled = !canApply;

    const footer = h(
      "div",
      { class: "hub-import-footer" },
      conflictGroup,
      h("div", { class: "hub-import-actions" }, cancelBtn, applyBtn),
    );
    previewEl.append(footer);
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
