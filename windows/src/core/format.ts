// Pequenos formatadores compartilhados.

/** Número com dois dígitos: 7 vira "07". */
export function pad2(n: number): string {
  return String(n).padStart(2, "0");
}
