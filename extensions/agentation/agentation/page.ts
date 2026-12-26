import { useSyncExternalStore } from "react";

/**
 * What Agentation must be told of the page around it. The SDK has neither,
 * so both are read off the browser's page, and nothing here names kb's own.
 */

/** Whether the page is drawn dark: Agentation asks for one of its two themes. */
export const useDark = (): boolean => useSyncExternalStore(onRootChange, dark);

function onRootChange(listener: () => void): () => void {
  const root = new MutationObserver(listener);
  root.observe(document.documentElement, { attributes: true });
  return () => root.disconnect();
}

let read: { readonly color: string; readonly dark: boolean } | undefined;

function dark(): boolean {
  const color = getComputedStyle(document.body).backgroundColor;
  if (read?.color !== color) read = { color, dark: lightness(color) < 0.5 };
  return read.dark;
}

/** How light any CSS colour is, 0 to 1: painted, as it may be in any colour space. */
function lightness(color: string): number {
  const pen = new OffscreenCanvas(1, 1).getContext("2d");
  if (pen === null) return 1;
  pen.fillStyle = color;
  pen.fillRect(0, 0, 1, 1);
  const [red = 0, green = 0, blue = 0] = pen.getImageData(0, 0, 1, 1).data;
  return (0.299 * red + 0.587 * green + 0.114 * blue) / 255;
}

/** The page's path. Agentation keeps a page's comments under it, and hears no move within the page. */
export const usePath = (): string => useSyncExternalStore(onMove, () => window.location.pathname);

function onMove(listener: () => void): () => void {
  // A browser without the Navigation API still tells of its back and forward buttons.
  const [moves, kind] =
    "navigation" in window
      ? [window.navigation as EventTarget, "currententrychange"]
      : [window, "popstate"];
  moves.addEventListener(kind, listener);
  return () => moves.removeEventListener(kind, listener);
}
