// Static manifest of command button label keys sent dynamically by Rust
// (`src-tauri/src/mochi/buttons.rs` `SPECS`). Importing this module from
// `src/pill/main.ts` lets `scripts/i18n-projection.mjs` include all command
// button translations in `virtual:i18n-scope/pill` without loading the full
// i18n catalog.

import { N_ } from "../i18n/runtime";

export const COMMAND_BUTTON_LABELS = [
  N_("Previous track"),
  N_("Play"),
  N_("Pause"),
  N_("Next track"),
  N_("Volume down"),
  N_("Volume up"),
  N_("Mute"),
  N_("Dim screen"),
  N_("Full brightness"),
  N_("Windows side by side"),
  N_("Undo"),
  N_("Lock screen"),
  N_("Talk to the PC agent"),
  N_("Talk to web browsing"),
] as const;
