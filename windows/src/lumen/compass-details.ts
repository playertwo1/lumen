import { h, informativeCanvas } from "../views/dom";
import { tl } from "../i18n/runtime";
import type { ViewActions, ViewHost } from "../views/views";
import { drawCompass } from "./compass";

export function buildWardrobe(_actions: ViewActions): ViewHost {
  const canvas = informativeCanvas(tl("Lumen compass"), {
    width: 160,
    height: 160,
  });
  canvas.style.width = "80px";
  canvas.style.height = "80px";
  const el = h(
    "div",
    { class: "view" },
    h(
      "div",
      { class: "card" },
      h(
        "div",
        { class: "stack", style: "align-items:center;text-align:center" },
        canvas,
        h("strong", { text: tl("Paper compass") }),
        h("span", {
          text: tl("Indigo, sand, and terracotta guide Lumen sessions."),
        }),
      ),
    ),
  );
  const ctx = canvas.getContext("2d");
  return {
    el,
    sync() {
      if (ctx) {
        ctx.clearRect(0, 0, canvas.width, canvas.height);
        drawCompass(ctx, 160, 160);
      }
    },
  };
}
