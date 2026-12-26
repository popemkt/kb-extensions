/** The text of the comments: what Agentation wrote, with kb's two lines under each comment's heading. */

/** What the text says of a comment, as Agentation keeps it. */
export interface Kept {
  readonly element: string;
  readonly elementPath: string;
  readonly comment: string;
  readonly attributes?: Readonly<Record<string, string>>;
}

/** kb's lines for a comment, each ending its line; none where kb knows nothing of it. */
export type Lines = (comment: Kept) => readonly string[];

const heading = (at: number, { element }: Kept): string => `\n### ${at + 1}. ${element}\n`;

/**
 * `output` with kb's lines for each comment. Every line of Agentation's
 * stays as it wrote it. A comment whose heading it does not have (the compact
 * detail writes none) gets no lines.
 */
export function withLines(output: string, comments: readonly Kept[], lines: Lines): string {
  let done = "";
  let rest = output;
  for (const [at, comment] of comments.entries()) {
    const title = heading(at, comment);
    const start = rest.indexOf(title);
    if (start === -1) continue;
    const end = start + title.length;
    done += rest.slice(0, end) + lines(comment).join("");
    rest = rest.slice(end);
  }
  return done + rest;
}

/**
 * The comments of a page that is not open, in Agentation's headings: it
 * exports no writer for one, so this says only where each comment is and
 * what it says.
 */
export function pageText(path: string, comments: readonly Kept[], lines: Lines): string {
  const blocks = comments.map(
    (comment, at) =>
      `${heading(at, comment)}**Location:** ${comment.elementPath}\n**Feedback:** ${comment.comment}\n`,
  );
  return withLines(`## Page Feedback: ${path}\n${blocks.join("")}`, comments, lines);
}

const LONGEST = 120;

/**
 * kb's lines, from what `place` says of a comment. A node is named by the
 * text `texts` holds under its id; what drew it by its mark, which is what
 * finds it in the code.
 */
export function kbLines(
  place: (comment: Kept) => { readonly drawnBy?: string; readonly node?: string },
  texts: ReadonlyMap<string, string>,
): Lines {
  return (comment) => {
    const { drawnBy, node } = place(comment);
    const lines: string[] = [];
    if (drawnBy !== undefined) lines.push(`**Drawn by:** ${drawnBy}\n`);
    if (node !== undefined) {
      const text = (texts.get(node) ?? "").replaceAll(/\s+/g, " ").trim().slice(0, LONGEST);
      lines.push(`**Node:** ${`${text} (${node})`.trim()}\n`);
    }
    return lines;
  };
}
