import { expect, test } from "bun:test";
import { kbLines, pageText, withLines } from "../../extensions/agentation/agentation/text.ts";

const lines = kbLines(
  ({ attributes = {} }) => attributes,
  new Map([["n1", "Pick\n  a venue"]]),
);

const comment = (element: string, attributes?: Record<string, string>) => ({
  element,
  elementPath: ".row > .text",
  comment: `about ${element}`,
  ...(attributes === undefined ? {} : { attributes }),
});
const section = comment('link "All graphs"', { drawnBy: "ui.sidebar graph.section" });
const row = comment("paragraph", { drawnBy: "ui.row", node: "n1" });
const outside = comment("paragraph");

test("each comment's lines stand under its own heading, and Agentation's lines stay", () => {
  const output = [
    "## Page Feedback: /",
    "",
    '### 1. link "All graphs"',
    "**Location:** a",
    "**Feedback:** quotes ### 2. paragraph",
    "",
    "### 2. paragraph",
    "**Location:** b",
    "",
    "### 3. paragraph",
    "**Location:** c",
    "",
  ].join("\n");
  const said = withLines(output, [section, row, outside], lines);
  expect(said).toBe(
    output
      .replace("**Location:** a", "**Drawn by:** ui.sidebar graph.section\n**Location:** a")
      .replace(
        "**Location:** b",
        "**Drawn by:** ui.row\n**Node:** Pick a venue (n1)\n**Location:** b",
      ),
  );
});

test("a text with no headings stays as it is", () => {
  const compact = "1. **paragraph**: about paragraph\n";
  expect(withLines(compact, [row], lines)).toBe(compact);
});

test("a node with no text is named by its id alone", () => {
  const unread = kbLines(() => ({ node: "n1" }), new Map());
  expect(unread(row)).toEqual(["**Node:** (n1)\n"]);
});

test("a page that is not open is written in the same headings", () => {
  expect(pageText("/node/n1", [row], lines)).toBe(
    [
      "## Page Feedback: /node/n1",
      "",
      "### 1. paragraph",
      "**Drawn by:** ui.row",
      "**Node:** Pick a venue (n1)",
      "**Location:** .row > .text",
      "**Feedback:** about paragraph",
      "",
    ].join("\n"),
  );
});
