import { liveBannerSlot } from "../core/live-region";

/** One write at a time; keep the form intact until the native store confirms it. */
export function pageSave(page: HTMLElement) {
  const error = liveBannerSlot({
    class: "hub-warn",
    politeness: "assertive",
    hideWhenEmpty: true,
  });
  page.append(error.el);
  let pending = false;
  return async (
    write: () => Promise<void>,
  ): Promise<"saved" | "failed" | "pending"> => {
    if (pending) return "pending";
    pending = true;
    error.clear();
    const controls = [
      ...page.querySelectorAll<
        | HTMLInputElement
        | HTMLSelectElement
        | HTMLTextAreaElement
        | HTMLButtonElement
      >("input, select, textarea, button"),
    ].map((el) => ({ el, disabled: el.disabled }));
    for (const { el } of controls) el.disabled = true;
    try {
      await write();
      return "saved";
    } catch (cause) {
      error.show(cause instanceof Error ? cause.message : String(cause), {
        force: true,
      });
      return "failed";
    } finally {
      for (const { el, disabled } of controls) el.disabled = disabled;
      pending = false;
    }
  };
}
