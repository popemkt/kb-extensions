import { pointMark } from "kb-ext-sdk/page";
import type { Kept } from "./text.ts";

/**
 * Where a pressed element stands in kb: what drew it, and the node it shows.
 * With each comment Agentation keeps the attributes it is told to read off
 * the element itself (`identifyingAttributes`), while kb marks the boxes
 * around it. So as a press starts down the page, before Agentation hears it,
 * the pressed element is given both as attributes of its own.
 *
 * They are not `data-*`: Agentation would put those in the element's path.
 */
const DRAWN_BY = "kb-drawn-by";
const NODE = "kb-node";
export const WHERE: readonly string[] = [DRAWN_BY, NODE];

/** Where a comment was left, off the attributes Agentation kept with it. */
export function whereLeft({ attributes = {} }: Kept): { drawnBy?: string; node?: string } {
  const { [DRAWN_BY]: drawnBy, [NODE]: node } = attributes;
  return { ...(drawnBy === undefined ? {} : { drawnBy }), ...(node === undefined ? {} : { node }) };
}

/** The mark on the box a point's contributions are drawn in, as the SDK makes it. */
const [POINT = ""] = Object.keys(pointMark());
/**
 * The marks on what one contribution draws, and on what shows a node. The
 * SDK makes neither, so kb may rename them: a comment then goes without the
 * line, or names the point alone.
 */
const CONTRIBUTION = "data-kb-contribution";
const SHOWN = "data-node-id";

/** The value of `mark` on the nearest box round `element` that has it. */
const nearest = (element: Element, mark: string): string | null =>
  element.closest(`[${mark}]`)?.getAttribute(mark) ?? null;

/** What drew `element`: `ui.sidebar graph.section`, or the point alone where kb marks no contribution. */
function drawnBy(element: Element): string | null {
  // A mark may name several, `<point>=<contribution>` each: the last is the innermost.
  const one = nearest(element, CONTRIBUTION)?.split(" ").at(-1);
  if (one !== undefined) return decodeURIComponent(one.replace("=", " "));
  return nearest(element, POINT)?.split(" ").at(-1) ?? null;
}

function give(event: MouseEvent): void {
  const [pressed] = event.composedPath();
  if (!(pressed instanceof Element)) return;
  for (const [name, value] of [
    [DRAWN_BY, drawnBy(pressed)],
    [NODE, nearest(pressed, SHOWN)],
  ] as const) {
    if (value === null) pressed.removeAttribute(name);
    else pressed.setAttribute(name, value);
  }
}

/** Give every pressed element its place, until stopped. */
export function giveWhere(): () => void {
  // The window hears a press before the document, where Agentation listens.
  window.addEventListener("click", give, true);
  return () => {
    window.removeEventListener("click", give, true);
    for (const name of WHERE)
      for (const element of document.querySelectorAll(`[${name}]`)) element.removeAttribute(name);
  };
}
