/** What a chat turn may send. A screen capture goes out as an image only with the question that follows it, once. */
export function questionContext(
  first: boolean,
  file: { name: string; path: string; capture?: boolean } | null,
  win: { appName: string; title: string; url?: string | null } | null,
  captureSent = false,
):
  | { kind: "file"; name: string; path: string }
  | { kind: "capture"; name: string; path: string }
  | { kind: "window"; appName: string; title: string; url?: string }
  | null {
  if (win)
    return {
      kind: "window",
      appName: win.appName,
      title: win.title,
      url: win.url ?? undefined,
    };
  if (file?.capture)
    return captureSent
      ? null
      : { kind: "capture", name: file.name, path: file.path };
  if (first && file) return { kind: "file", name: file.name, path: file.path };
  return null;
}
