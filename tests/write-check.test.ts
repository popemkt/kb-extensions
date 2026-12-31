import { expect, test } from "bun:test";
import { Effect } from "effect";
import { cp, mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { resolveKbSrc } from "./kitty/kb-harness.ts";
import { KITTY_FIELDS as F, KITTY_TAGS as T } from "../extensions/kitty/kitty/model.ts";

const packages = join(resolveKbSrc(), "packages");
const runtime = join(packages, "app/runtime/src");
const { STORE_BACKENDS, createStore } = await import(join(runtime, "store-selection.ts"));
const { bunFileSystemLayer } = await import(join(runtime, "platform.ts"));
const { openKb } = await import(join(runtime, "session.ts"));
const { invoke } = await import(join(runtime, "invoke.ts"));
const { trustExtension } = await import(join(packages, "app/test-kit/src/extension-files.ts"));
const { persistEffect } = await import(join(packages, "application/operations/src/index.ts"));
const { KbStore } = await import(join(packages, "contract/contracts/src/index.ts"));

for (const backend of STORE_BACKENDS) {
  test(`${backend}: checks judge a write without an action and only the values being changed`, async () => {
    const scratch = await mkdtemp(join(tmpdir(), "kb-write-checks-"));
    const root = join(scratch, "root");
    const previous = { KB_HOME: process.env.KB_HOME, KB_DATA: process.env.KB_DATA };
    try {
      process.env.KB_HOME = join(scratch, "home");
      process.env.KB_DATA = join(scratch, "data");
      await mkdir(root);
      await Effect.runPromise(createStore(root, backend).pipe(Effect.provide(bunFileSystemLayer)));
      const families = ["kitty", "rating"];
      for (const name of families) {
        const source = join(import.meta.dir, "..", "extensions", name);
        for (const file of [name, name + ".ts", name + ".manifest.json", name + ".page.tsx"]) {
          await cp(join(source, file), join(root, ".kb/extensions", file), { recursive: true });
        }
        await trustExtension(root, name + ".ts");
      }
      const ctx = await openKb(root);
      const switchChecks = async (on: boolean) => {
        for (const name of families) {
          expect(await invoke(ctx, { id: "extension.switch", input: { name, on } })).toMatchObject({ status: "succeeded" });
        }
      };
      const write = (amount: number, rating: number, text: string, customField?: string) => {
        const at = "2026-06-01T00:00:00.000Z";
        const props = {
          "sys.f.type": [{ t: "ref", v: T.item }],
          [F.itemAmount]: [{ t: "num", v: amount }],
          "rating.f.rating": [{ t: "num", v: rating }],
        };
        const row = { id: "item", text, props, children: [], createdAt: at, updatedAt: at };
        const upserts = [row];
        if (customField) {
          const stars = ctx.index.getNode("rating.f.rating");
          upserts.push({ ...stars, id: customField, text: customField });
          Object.assign(props, { [customField]: [{ t: "num", v: 8 }] });
        }
        return Effect.runPromise(
          persistEffect(ctx, { upserts, deletes: [] }, { systemWrites: "forced" }).pipe(
            Effect.provideService(KbStore, ctx.store),
            Effect.match({ onSuccess: () => null, onFailure: (error) => error }),
          ),
        );
      };

      await switchChecks(false);
      expect(await write(-1, 9, "old")).toBeNull();
      await switchChecks(true);
      expect(await write(-1, 9, "mine")).toBeNull();
      const revision = ctx.store.txTail.head();
      expect(await write(-2, 9, "bad amount")).toMatchObject({ details: { decidedBy: { plugin: "kitty" } } });
      for (const stars of [0, 1.5, 6]) {
        expect(await write(-1, stars, "bad rating")).toMatchObject({ details: { decidedBy: { plugin: "rating" } } });
      }
      // The field and its first value are in the same write, with the value first.
      expect(await write(-1, 9, "new stars", "my.stars")).toMatchObject({
        details: { decidedBy: { plugin: "rating" } },
      });
      expect(ctx.store.txTail.head()).toBe(revision);
      expect(await write(-1, 5, "fix rating")).toBeNull();
      expect(await write(0, 1, "fix amount")).toBeNull();
    } finally {
      for (const [key, value] of Object.entries(previous)) {
        if (value === undefined) delete process.env[key];
        else process.env[key] = value;
      }
      await rm(scratch, { recursive: true, force: true });
    }
  }, 30000);
}
