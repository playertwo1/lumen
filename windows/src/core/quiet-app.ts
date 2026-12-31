// Perfis por app ("só avisos importantes"): quais aberturas automáticas passam.

export const AUTOMATIC_VIEWS: ReadonlySet<string> = new Set([
  "finished",
  "error",
  "confused",
  "update",
  "recap",
  "whatsNew",
  "taskReminder",
  "fala",
  "mail",
  "note",
  "greeting",
]);

/** Esta abertura automática passa no perfil "só avisos importantes"? */
export function popAllowed(quiet: boolean, view: string | null): boolean {
  if (!quiet) return true;
  if (view === null) return false; // revelar o compacto sozinho
  return !AUTOMATIC_VIEWS.has(view);
}
