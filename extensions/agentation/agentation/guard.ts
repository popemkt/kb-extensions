/**
 * What is Agentation's and not the page's. It takes the page's clicks, and
 * leaves kb its pointer events, its double clicks and its keys. But kb
 * selects and moves a canvas's cards by those, closes a popover on them, and
 * writes a row from its keys. So kb does not hear:
 *
 * - a press on the toolbar, which would close the popover to be commented on;
 * - a press while Agentation is pointing, so a comment on a card moves nothing;
 * - a key between such a press and the comment box taking the keyboard, which
 *   may be half a second the first time. What is typed then is put in the box.
 */

/** Whether Agentation is taking clicks: it says so only by the cursor it gives the page. */
function pointing(): boolean {
  // A page kb frames is pointed at by the toolbar outside it.
  const page = window.frameElement?.ownerDocument ?? document;
  return page.getElementById("agentation-cursor") !== null;
}

const onToolbar = (event: Event): boolean =>
  event
    .composedPath()
    .some((at) => at instanceof HTMLElement && at.localName === "agentation-toolbar");

function keepPress(event: Event): void {
  if (onToolbar(event) ? event.type === "pointerdown" : pointing())
    event.stopImmediatePropagation();
}

/** How long a press waits for its comment box: longer than one has taken, and not for one that never comes. */
const LONGEST_WAIT = 2000;

/** What was typed since the press whose box has not opened yet; null, none is awaited. */
let typed: string | null = null;
let givingUp: ReturnType<typeof setTimeout> | undefined;

function awaitBox(event: Event): void {
  if (onToolbar(event) || !pointing()) return;
  typed = "";
  clearTimeout(givingUp);
  givingUp = setTimeout(() => (typed = null), LONGEST_WAIT);
  // The press put the caret in the row it was on, where composed text would go before any key could be kept.
  if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
}

function keepKey(event: KeyboardEvent): void {
  if (typed === null || event.metaKey || event.ctrlKey || event.altKey) return;
  event.preventDefault();
  event.stopImmediatePropagation();
  if (event.type !== "keydown") return;
  if (event.key.length === 1) typed += event.key;
  else if (event.key === "Backspace") typed = typed.slice(0, -1);
}

function handOver(event: FocusEvent): void {
  const [box] = event.composedPath();
  if (typed === null || !onToolbar(event) || !(box instanceof HTMLTextAreaElement)) return;
  clearTimeout(givingUp);
  // Once the box is done opening; keys are kept until then, so they stay in order.
  setTimeout(() => {
    const text = typed;
    typed = null;
    if (text === null || text === "") return;
    box.setRangeText(text, box.selectionStart, box.selectionEnd, "end");
    box.dispatchEvent(new InputEvent("input", { bubbles: true, data: text }));
  });
}

/** Keep Agentation's presses, and the keys that follow one, from the page, until stopped. */
export function keepFromPage(): () => void {
  const heard = new AbortController();
  // The window hears an event before anything on the page does.
  const options = { capture: true, signal: heard.signal };
  for (const kind of ["pointerdown", "dblclick"] as const)
    window.addEventListener(kind, keepPress, options);
  window.addEventListener("click", awaitBox, options);
  for (const kind of ["keydown", "keypress", "keyup"] as const)
    window.addEventListener(kind, keepKey, options);
  window.addEventListener("focusin", handOver, options);
  return () => {
    heard.abort();
    clearTimeout(givingUp);
    typed = null;
  };
}
