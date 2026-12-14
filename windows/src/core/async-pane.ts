// Estado assíncrono compartilhado pelos painéis do painel grande: distingue carregamento,
// dados prontos (inclusive lista vazia) e falha com mensagem para recuperação explícita.

export type AsyncPaneState<T> =
  | { status: "loading" }
  | { status: "ready"; data: T }
  | { status: "error"; message: string };

export function paneLoading<T = never>(): AsyncPaneState<T> {
  return { status: "loading" };
}

export function paneReady<T>(data: T): AsyncPaneState<T> {
  return { status: "ready", data };
}

export function paneError<T = never>(message: string): AsyncPaneState<T> {
  return { status: "error", message };
}

/** Transforma os dados prontos mantendo `loading` e `error` intactos. */
export function mapPaneState<T, U>(
  state: AsyncPaneState<T>,
  fn: (data: T) => U,
): AsyncPaneState<U> {
  if (state.status !== "ready") return state;
  return { status: "ready", data: fn(state.data) };
}

/** Devolve os dados quando prontos, ou `null` durante carregamento/erro. */
export function paneData<T>(state: AsyncPaneState<T>): T | null {
  return state.status === "ready" ? state.data : null;
}
