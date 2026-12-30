import { cp, mkdtemp, mkdir, rm } from "node:fs/promises";
import { existsSync, mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { Effect } from "effect";

const REPO_ROOT = resolve(dirname(import.meta.dir), "..");
const KITTY_DIR = join(REPO_ROOT, "extensions", "kitty");

// Ensure kb never falls back to the user's real KB_HOME / KB_DATA during tests.
const TEST_ENV_DIR = mkdtempSync(join(tmpdir(), "kitty-kb-env-"));
mkdirSync(join(TEST_ENV_DIR, "home"), { recursive: true });
mkdirSync(join(TEST_ENV_DIR, "data"), { recursive: true });
process.env["KB_HOME"] = join(TEST_ENV_DIR, "home");
process.env["KB_DATA"] = join(TEST_ENV_DIR, "data");
process.on("exit", () => {
  try {
    rmSync(TEST_ENV_DIR, { recursive: true, force: true });
  } catch {
    // ignore cleanup errors at exit
  }
});

export function resolveKbSrc(): string {
  const candidates = [
    process.env["KB_SRC"],
    process.env["KB"] ? resolve(dirname(process.env["KB"]), "..") : undefined,
    join(REPO_ROOT, ".kb-src"),
    "/private/tmp/kb-thats-me",
  ].filter((p): p is string => Boolean(p));

  for (const dir of candidates) {
    if (existsSync(join(dir, "packages", "app", "server", "src", "index.ts"))) {
      return dir;
    }
  }
  throw new Error(
    `Could not locate kb source (set KB_SRC or KB, or checkout .kb-src). Checked: ${candidates.join(", ")}`,
  );
}

export interface ActionReceiptJson {
  readonly status: "succeeded" | "failed";
  readonly id: string;
  readonly output?: unknown;
  readonly code?: string;
  readonly message?: string;
  readonly details?: unknown;
}

export interface CallOptions {
  readonly asPage?: boolean;
  readonly caller?: "person" | "program";
  readonly script?: { readonly subject: string | null; readonly grant: unknown };
  readonly seen?: unknown;
  readonly approved?: boolean;
}

export interface KittyTestStore {
  readonly root: string;
  readonly url: string;
  call(
    who: string | null,
    id: string,
    input: Record<string, unknown>,
    opts?: CallOptions,
  ): Promise<ActionReceiptJson>;
  stop(): Promise<void>;
}

export const ANA_LOGIN = "ana@github";
export const BO_LOGIN = "bo@github";
export const ANA_ID = `tailscale:${ANA_LOGIN}`;
export const BO_ID = `tailscale:${BO_LOGIN}`;

export async function openKittyStore(opts: {
  readonly people?: readonly string[];
  readonly local?: boolean;
  readonly seedGroup?: boolean;
} = {}): Promise<KittyTestStore> {
  const kbSrc = resolveKbSrc();
  const serverMod = await import(join(kbSrc, "packages", "app", "server", "src", "index.ts"));

  const scratch = await mkdtemp(join(tmpdir(), "kitty-kb-test-"));
  const root = join(scratch, "root");
  const extDir = join(root, ".kb", "extensions");
  await mkdir(extDir, { recursive: true });
  await cp(join(KITTY_DIR, "kitty.ts"), join(extDir, "kitty.ts"));
  await cp(join(KITTY_DIR, "kitty.manifest.json"), join(extDir, "kitty.manifest.json"));
  await cp(join(KITTY_DIR, "kitty.page.tsx"), join(extDir, "kitty.page.tsx"));
  await cp(join(KITTY_DIR, "kitty"), join(extDir, "kitty"), { recursive: true });

  const people = opts.people ?? [ANA_LOGIN, BO_LOGIN];
  const identity = opts.local
    ? []
    : serverMod.identityPlugins({ providers: [{ kind: "tailscale", people: [...people] }] });

  const handle = await Effect.runPromise(
    serverMod.startUi({
      root,
      port: 0,
      openBrowser: false,
      identity,
    }),
  );

  const origin = new URL(handle.url).origin;

  async function call(
    who: string | null,
    id: string,
    input: Record<string, unknown>,
    callOpts: CallOptions = {},
  ): Promise<ActionReceiptJson> {
    const headers: Record<string, string> = { "content-type": "application/json" };
    if (callOpts.asPage !== false) headers["origin"] = origin;
    if (who !== null) {
      headers["Tailscale-User-Login"] = who;
      headers["Tailscale-User-Name"] = who === ANA_LOGIN ? "Ana Silva" : who === BO_LOGIN ? "Bo Chen" : who;
    }
    const body: Record<string, unknown> = { id, input };
    if (callOpts.caller !== undefined) body["caller"] = callOpts.caller;
    if (callOpts.script !== undefined) body["script"] = callOpts.script;
    if (callOpts.seen !== undefined) body["seen"] = callOpts.seen;
    if (callOpts.approved !== undefined) body["approved"] = callOpts.approved;
    const res = await fetch(`${handle.url}/api/action`, {
      method: "POST",
      headers,
      body: JSON.stringify(body),
    });
    return (await res.json()) as ActionReceiptJson;
  }

  // Trust kitty extension inside this disposable store
  const actorForSetup = opts.local ? null : ANA_LOGIN;
  const listed = await call(actorForSetup, "extension.list", {});
  if (listed.status !== "succeeded") {
    await Effect.runPromise(handle.stop);
    await rm(scratch, { recursive: true, force: true });
    throw new Error(`extension.list failed: ${JSON.stringify(listed)}`);
  }
  const exts = (listed.output as { extensions: { name: string; status: string; digest?: string }[] }).extensions;
  const kitty = exts.find((e) => e.name === "kitty");
  if (!kitty) throw new Error("kitty extension not discovered");
  if (kitty.status !== "loaded" && kitty.digest) {
    const trusted = await call(actorForSetup, "sandbox.trust", { digest: kitty.digest });
    if (trusted.status !== "succeeded") {
      await Effect.runPromise(handle.stop);
      await rm(scratch, { recursive: true, force: true });
      throw new Error(`sandbox.trust failed: ${JSON.stringify(trusted)}`);
    }
  }

  if (opts.seedGroup !== false) {
    for (const [id, input] of [
      ["node.add", { id: "m.alex", text: "Alex", parent: null, tags: ["kitty.tag.member"] }],
      ["node.add", { id: "m.sam", text: "Sam", parent: null, tags: ["kitty.tag.member"] }],
      [
        "node.add",
        {
          id: "g.stuff",
          text: "Stuff",
          parent: null,
          tags: ["kitty.tag.group"],
          props: [
            { field: "kitty.f.currency", value: { t: "str", v: "EUR" } },
            { field: "kitty.f.members", value: { t: "ref", v: "m.alex" } },
            { field: "kitty.f.members", value: { t: "ref", v: "m.sam" } },
          ],
        },
      ],
    ] as const) {
      const r = await call(actorForSetup, id, input as Record<string, unknown>);
      if (r.status !== "succeeded") {
        throw new Error(`seed ${id} failed: ${JSON.stringify(r)}`);
      }
    }
  }

  return {
    root,
    url: handle.url,
    call,
    stop: async () => {
      await Effect.runPromise(handle.stop);
      await rm(scratch, { recursive: true, force: true });
    },
  };
}
