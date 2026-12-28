// Drop zone, upload progress and the "what do you want to do with it" card —
// ports of UploadView / UploadingView / ChooseView from IslandViewContent.swift.

import { h, clear } from "./dom";
import { createProgressBar } from "../core/progress";
import { State } from "../core/state";
import { HOST_OS } from "../core/pills";
import type { ViewActions, ViewHost } from "./views";
import { N_, t, tl } from "../i18n/runtime";

/** Dashed rounded rect drawn as SVG so the dashes can march like on macOS. */
function dashedFrame(): SVGSVGElement {
  const ns = "http://www.w3.org/2000/svg";
  const el = document.createElementNS(ns, "svg");
  el.setAttribute("class", "drop-frame");
  el.setAttribute("preserveAspectRatio", "none");
  el.setAttribute("aria-hidden", "true");
  const rect = document.createElementNS(ns, "rect");
  rect.setAttribute("x", "0.75");
  rect.setAttribute("y", "0.75");
  rect.setAttribute("width", "calc(100% - 1.5px)");
  rect.setAttribute("height", "calc(100% - 1.5px)");
  rect.setAttribute("rx", "20");
  rect.setAttribute("fill", "none");
  rect.setAttribute("stroke-width", "1.5");
  rect.setAttribute("stroke-dasharray", "6 5");
  el.append(rect);
  return el;
}

export function buildUpload(): ViewHost {
  const frame = dashedFrame();
  const title = h("div", {
    class: "drop-title",
    text: tl("Drop your files here"),
  });
  const tags = h(
    "div",
    { class: "drop-tags" },
    ...[N_("PDF"), N_("Images"), N_("Code"), N_("Docs")].map((chip) =>
      h("span", { text: tl(chip) }),
    ),
  );
  const card = h(
    "div",
    { class: "card drop-card" },
    frame,
    h("div", { class: "drop-body" }, title, tags),
  );
  const el = h("div", { class: "view" }, card);

  return {
    el,
    sync() {
      card.classList.toggle("over", State.fileDragOver);
    },
  };
}

let uploadLabelUid = 0;

export function buildUploading(): ViewHost {
  const labelId = `up-name-${++uploadLabelUid}`;
  const label = h("span", { class: "up-name", id: labelId });
  const percent = h("span", { class: "up-pct" });
  const fill = h("div", { class: "up-fill" });
  const glow = h("div", { class: "up-glow" });
  const track = h("div", { class: "up-track" }, fill, glow);
  const progress = createProgressBar({
    track,
    labelledBy: labelId,
  });
  const card = h(
    "div",
    { class: "card up-card" },
    h("div", { class: "up-row" }, label, percent),
    track,
  );
  const el = h("div", { class: "view" }, card);
  let lastFileKey: string | null = null;
  let lastProgress = -1;

  return {
    el,
    sync() {
      const done = State.uploadProgress >= 0.999;
      const pct = Math.round(
        Math.max(0, Math.min(1, State.uploadProgress)) * 100,
      );
      const fileName = State.droppedFile?.name ?? t("file");
      const fileKey = `${State.droppedFile?.path ?? ""}|${fileName}`;
      if (fileKey !== lastFileKey || State.uploadProgress < lastProgress) {
        progress.reset();
        lastFileKey = fileKey;
      }
      lastProgress = State.uploadProgress;

      const uploadingText = t("Uploading {name}", { name: fileName });
      const doneName = State.droppedFile?.name ?? t("File");
      label.textContent = done ? `✓  ${doneName}` : uploadingText;
      label.classList.toggle("done", done);
      percent.textContent = done ? "" : `${pct} %`;
      const w = State.uploadProgress * 526;
      fill.style.width = `${w}px`;
      glow.style.transform = `translateX(${Math.max(0, w - 14)}px)`;
      glow.style.opacity = State.uploadProgress > 0.01 ? "1" : "0";
      card.classList.toggle("done", done);

      if (done) {
        progress.complete(`${doneName}${t(" is ready.")}`, {
          valueText: "100 %",
        });
      } else {
        progress.start(uploadingText);
        progress.setValue(pct, {
          valueText: `${pct} %`,
          announcement: `${uploadingText} ${pct} %`,
        });
      }
    },
  };
}

export function buildChoose(actions: ViewActions): ViewHost {
  const title = h("div", { class: "title" });
  const sub = h("div", {
    class: "sub",
    text: tl("What do you want to do with it?"),
  });
  let drafting = false;
  const ask = h("button", {
    class: "btn primary",
    text: tl("Ask a question"),
    onclick: () => {
      if (State.droppedFileReady && !drafting) actions.setView("prompt");
    },
  });
  const cancel = h("button", {
    class: "btn secondary",
    text: tl("Cancel"),
    onclick: () => {
      if (!drafting) actions.cancelDrop();
    },
  });
  const email =
    HOST_OS === "windows"
      ? h("button", {
          class: "btn secondary",
          text: tl("Send by email"),
          onclick: async () => {
            if (drafting || !State.droppedFileReady) return;
            drafting = true;
            syncButtons();
            try {
              await actions.draftDroppedFile();
            } finally {
              drafting = false;
              syncButtons();
            }
          },
        })
      : null;
  function syncButtons() {
    ask.disabled = drafting || !State.droppedFileReady;
    cancel.disabled = drafting;
    if (email) email.disabled = drafting || !State.droppedFileReady;
  }
  const row = h("div", { class: "actions" }, ask, cancel, email);
  const el = h(
    "div",
    { class: "view" },
    h(
      "div",
      { class: "card" },
      h(
        "div",
        { class: "stack", style: "padding:0 18px 0 98px" },
        title,
        sub,
        row,
      ),
    ),
  );

  return {
    el,
    sync() {
      syncButtons();
      clear(title);
      title.append(
        h("b", { text: State.droppedFile?.name ?? t("file") }),
        document.createTextNode(t(" is ready.")),
      );
    },
  };
}
