import { useSyncExternalStore } from "react";

/** Whether the toolbar is on is this browser's own, as the comments Agentation keeps beside it are. */
const KEY = "kb-agentation";
const listeners = new Set<() => void>();

const switched = (): boolean => localStorage.getItem(KEY) === "on";

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  // Another tab's switch, and the page around a framed copy of kb.
  window.addEventListener("storage", listener);
  return () => {
    listeners.delete(listener);
    window.removeEventListener("storage", listener);
  };
}

export const useSwitched = (): boolean => useSyncExternalStore(subscribe, switched);

export function toggle(): void {
  if (switched()) localStorage.removeItem(KEY);
  else localStorage.setItem(KEY, "on");
  for (const listener of listeners) listener();
}
