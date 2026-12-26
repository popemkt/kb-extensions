import { invokeAction } from "kb-ext-sdk/page";
import { kbLines, pageText, withLines, type Kept, type Lines } from "./text.ts";
import { getStorageKey, loadAnnotations } from "./vendor/agentation/index.mjs";
import { whereLeft } from "./where.ts";

const TEXTS =
  "[:find ?id ?text :in $ [?id ...] :where [?n :node/id ?id] [?n :node/text ?text]]";

/** kb's lines for `comments`: the nodes they name are read once, as the graph holds them now. */
async function linesFor(comments: readonly Kept[]): Promise<Lines> {
  const ids = new Set(comments.flatMap((comment) => whereLeft(comment).node ?? []));
  const texts = new Map<string, string>();
  if (ids.size > 0) {
    const receipt = await invokeAction("graph.query", { query: TEXTS, inputs: [[...ids]] });
    // Without an answer the lines name their nodes by id alone.
    if (receipt.status === "succeeded") {
      const { rows } = receipt.output as { readonly rows: readonly (readonly [string, string])[] };
      for (const [id, text] of rows) texts.set(id, text);
    }
  }
  return kbLines(whereLeft, texts);
}

/** Put a text still being written on the clipboard, while the press that asked for it still counts. */
function put(text: Promise<string>): Promise<void> {
  const blob = text.then((said) => new Blob([said], { type: "text/plain" }));
  return navigator.clipboard.write([new ClipboardItem({ "text/plain": blob })]);
}

/** Copy `output` over again, with kb's lines: this page's comments, as Agentation has just copied them. */
export async function copyThisPage(output: string): Promise<void> {
  const comments = loadAnnotations(window.location.pathname);
  try {
    await put(linesFor(comments).then((lines) => withLines(output, comments, lines)));
  } catch {
    // Agentation's own copy stands: it can write one where the page may not, such as over plain http.
  }
}

/** The paths Agentation keeps comments under, in this browser. */
function pages(): readonly string[] {
  const prefix = getStorageKey("");
  return Object.keys(localStorage)
    .filter((key) => key.startsWith(prefix))
    .map((key) => key.slice(prefix.length))
    .sort();
}

/** Copy every page's comments as one text; with none, the clipboard stays as it is. */
export async function copyEveryPage(): Promise<void> {
  const kept = pages()
    .map((path) => ({ path, comments: loadAnnotations(path) }))
    .filter(({ comments }) => comments.length > 0);
  if (kept.length === 0) return;
  await put(
    linesFor(kept.flatMap(({ comments }) => comments)).then((lines) =>
      kept.map(({ path, comments }) => pageText(path, comments, lines)).join("\n"),
    ),
  );
}
