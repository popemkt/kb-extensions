/**
 * Red cases, both seen in a browser: a comment on a canvas card moved the
 * card, and what was typed before the first comment box opened went to the
 * page.
 */
import { afterEach, beforeEach, expect, test } from "bun:test";
import { Window } from "happy-dom";
import { keepFromPage } from "../../extensions/agentation/agentation/guard.ts";

const NAMES = ["window", "document", "HTMLElement", "HTMLTextAreaElement", "InputEvent"] as const;
const page = globalThis as unknown as Record<string, unknown>;
const before = NAMES.map((name) => page[name]);

let window: Window;
let heard: string[];
let stop: () => void;

beforeEach(() => {
  window = new Window({ url: "https://kb.test/" });
  for (const name of NAMES) page[name] = name === "window" ? window : window[name];
  window.document.body.innerHTML = "<main></main><agentation-toolbar></agentation-toolbar>";
  window.document
    .querySelector("agentation-toolbar")
    ?.attachShadow({ mode: "open" })
    .appendChild(window.document.createElement("textarea"));
  heard = [];
  stop = keepFromPage();
  for (const kind of ["pointerdown", "click", "dblclick", "keydown"])
    window.document.addEventListener(kind, (event) => heard.push(event.type));
});
afterEach(async () => {
  stop();
  await window.happyDOM.close();
  for (const [at, name] of NAMES.entries()) page[name] = before[at];
});

const point = () => {
  window.document.head.innerHTML = '<style id="agentation-cursor"></style>';
};

function press(selector: string): readonly string[] {
  heard = [];
  for (const kind of ["pointerdown", "click", "dblclick"])
    window.document
      .querySelector(selector)
      ?.dispatchEvent(new window.Event(kind, { bubbles: true, composed: true }));
  return heard;
}

function type(...keys: readonly string[]): readonly string[] {
  heard = [];
  for (const key of keys)
    window.document
      .querySelector("main")
      ?.dispatchEvent(new window.KeyboardEvent("keydown", { key, bubbles: true, cancelable: true }));
  return heard;
}

test("the page hears its presses until Agentation is pointing, and then only what Agentation takes itself", () => {
  expect(press("main")).toEqual(["pointerdown", "click", "dblclick"]);
  point();
  expect(press("main")).toEqual(["click"]);
  stop();
  expect(press("main")).toEqual(["pointerdown", "click", "dblclick"]);
});

test("a press on the toolbar is no press outside an open popover", () => {
  expect(press("agentation-toolbar")).toEqual(["click", "dblclick"]);
});

test("what is typed between a press and its comment box goes in the box, in order", async () => {
  expect(type("a")).toEqual(["keydown"]);
  point();
  press("main");
  expect(type("h", "u", "Backspace", "i", "Enter")).toEqual([]);

  const box = window.document.querySelector("agentation-toolbar")?.shadowRoot?.querySelector("textarea");
  if (!box) throw new Error("no box");
  const said: string[] = [];
  box.addEventListener("input", () => said.push(box.value));
  box.focus();
  // The box has the keyboard, and what was typed is not in it yet.
  expect(type("!")).toEqual([]);
  await Bun.sleep(5);
  expect(said).toEqual(["hi!"]);
  expect(type("b")).toEqual(["keydown"]);
});
