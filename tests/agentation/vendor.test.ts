import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const folder = join(import.meta.dir, "../../extensions/agentation");
const read = (path: string): string => readFileSync(join(folder, path), "utf8");

test("every vendored file is the published one, as the README lists it", () => {
  const listed = [...read("README.md").matchAll(/^\| `(vendor\/[^`]+)` \|.*\| `([0-9a-f]{64})` \|$/gm)];
  expect(listed.length).toBe(5);
  for (const [, path = "", sha256 = ""] of listed) {
    const bytes = readFileSync(join(folder, "agentation", path));
    expect([path, new Bun.CryptoHasher("sha256").update(bytes).digest("hex")]).toEqual([path, sha256]);
  }
});

test("Agentation still says it is pointing, and marks its toolbar, as the guard reads them", () => {
  const guard = read("agentation/guard.ts");
  const agentation = read("agentation/vendor/agentation/index.mjs");
  for (const name of ["agentation-cursor", "agentation-toolbar"]) {
    expect(guard).toContain(`"${name}"`);
    expect(agentation).toContain(`"${name}"`);
  }
  expect(agentation).toContain('"feedback-toolbar-theme"');
});
