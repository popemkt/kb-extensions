import { cp, mkdtemp, mkdir, rm } from "node:fs/promises";
import { existsSync, mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { Effect } from "effect";

const REPO_ROOT = resolve(dirname(import.meta.dir), "..");
const KITTY_DIR = join(REPO_ROOT, "extensions", "kitty");

let sharedEnvDir: string | null = null;
const activeCleanups = new Set<() => Promise<void>>();

function acquireEnvDir(): void {
  if (sharedEnvDir !== null) return;
  const dir = mkdtempSync(join(tmpdir(), "kitty-kb-env-"));
  mkdirSync(join(dir, "home"), { recursive: true });
  mkdirSync(join(dir, "data"), { recursive: true });
  process.env["KB_HOME"] = join(dir, "home");
  process.env["KB_DATA"] = join(dir, "data");
  sharedEnvDir = dir;
}

function releaseEnvDirIfIdle(): void {
  if (activeCleanups.size > 0 || sharedEnvDir === null) return;
  const dir = sharedEnvDir;
  sharedEnvDir = null;
  try {
    rmSync(dir, { recursive: true, force: true });
  } catch {
    // ignore cleanup errors
  }
}

process.on("exit", () => {
  if (sharedEnvDir !== null) {
    try {
      rmSync(sharedEnvDir, { recursive: true, force: true });
    } catch {
      // ignore cleanup errors at exit
    }
    sharedEnvDir = null;
  }
});

export function resolveKbSrc(): string {
  const candidates = [
    process.env["KB_SRC"],
    process.env["KB"] ? resolve(dirname(process.env["KB"]), "..") : undefined,
    join(REPO_ROOT, ".kb-src"),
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

export async function cli(store: KittyTestStore, ...args: string[]): Promise<ActionReceiptJson> {
  const run = Bun.spawn([join(resolveKbSrc(), "bin/kb"), "--root", store.root, "--json", ...args], {
    env: { ...process.env }, stderr: "pipe",
  });
  const [out, error] = await Promise.all([run.stdout.text(), run.stderr.text(), run.exited]);
  return JSON.parse(out || error);
}

export const ANA_LOGIN = "ana@github";
export const BO_LOGIN = "bo@github";
export const ANA_ID = `tailscale:${ANA_LOGIN}`;
export const BO_ID = `tailscale:${BO_LOGIN}`;

async function makeCannedAgentEntry(kbSrc: string, cannedAi: (input: unknown) => string) {
  const [agentMod, contractsMod, pluginMod] = await Promise.all([
    import(join(kbSrc, "packages", "extension", "agent", "src", "extension.ts")),
    import(join(kbSrc, "packages", "contract", "contracts", "src", "index.ts")),
    import(join(kbSrc, "packages", "domain", "plugin", "src", "index.ts")),
  ]);
  const Any = { parse: (v: unknown) => v };
  return {
    declaration: agentMod.agentExtension,
    entry: pluginMod.definePlugin({
      name: agentMod.agentExtension.name,
      namespace: contractsMod.extensionNamespace(agentMod.agentExtension.name),
      apply: (ctx: { contribute: (pt: unknown, v: unknown) => unknown }) =>
        ctx.contribute(
          contractsMod.ActionPoint,
          contractsMod.provideAction({
            id: "complete",
            title: "Canned complete",
            description: "Test stub",
            mode: { kind: "read" },
            inputSchema: Any,
            outputSchema: Any,
            effect: (input: unknown) => Effect.succeed({ text: cannedAi(input) }),
          }),
        ),
    }),
  };
}

export async function openKittyStore(opts: {
  readonly backend?: "jsonl" | "sqlite";
  readonly manifest?: object;
  readonly people?: readonly string[];
  readonly local?: boolean;
  readonly seedGroup?: boolean;
  readonly cannedAi?: (input: unknown) => string;
} = {}): Promise<KittyTestStore> {
  acquireEnvDir();
  const kbSrc = resolveKbSrc();
  const serverMod = await import(join(kbSrc, "packages", "app", "server", "src", "index.ts"));

  const scratch = await mkdtemp(join(tmpdir(), "kitty-kb-test-"));
  const root = join(scratch, "root");

  let handle: { readonly url: string; readonly stop: Effect.Effect<void> } | null = null;
  let cleaned = false;
  const cleanup = async () => {
    if (cleaned) return;
    cleaned = true;
    activeCleanups.delete(cleanup);
    try {
      if (handle !== null) await Effect.runPromise(handle.stop);
    } finally {
      await rm(scratch, { recursive: true, force: true });
      releaseEnvDirIfIdle();
    }
  };
  activeCleanups.add(cleanup);

  try {
    if (opts.backend) {
      const runtime = join(kbSrc, "packages/app/runtime/src");
      const { createStore } = await import(join(runtime, "store-selection.ts"));
      const { bunFileSystemLayer } = await import(join(runtime, "platform.ts"));
      await mkdir(root);
      await Effect.runPromise(createStore(root, opts.backend).pipe(Effect.provide(bunFileSystemLayer)));
    }
    const extDir = join(root, ".kb", "extensions");
    await mkdir(extDir, { recursive: true });
    await cp(join(KITTY_DIR, "kitty.ts"), join(extDir, "kitty.ts"));
    const manifest = join(extDir, "kitty.manifest.json");
    if (opts.manifest) await Bun.write(manifest, JSON.stringify(opts.manifest));
    else await cp(join(KITTY_DIR, "kitty.manifest.json"), manifest);
    await cp(join(KITTY_DIR, "kitty.page.tsx"), join(extDir, "kitty.page.tsx"));
    await cp(join(KITTY_DIR, "kitty"), join(extDir, "kitty"), { recursive: true });

    const people = opts.people ?? [ANA_LOGIN, BO_LOGIN];
    const identity = opts.local
      ? []
      : serverMod.identityPlugins({ providers: [{ kind: "tailscale", people: [...people] }] });
    const extensions = opts.cannedAi ? [await makeCannedAgentEntry(kbSrc, opts.cannedAi)] : undefined;

    handle = await Effect.runPromise(
      serverMod.startUi({
        root,
        port: 0,
        openBrowser: false,
        identity,
        ...(extensions ? { extensions } : {}),
      }),
    );

    const origin = new URL(handle.url).origin;
    const url = handle.url;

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
      const res = await fetch(`${url}/api/action`, {
        method: "POST",
        headers,
        body: JSON.stringify(body),
      });
      return (await res.json()) as ActionReceiptJson;
    }

    const actorForSetup = opts.local ? null : ANA_LOGIN;
    const listed = await call(actorForSetup, "extension.list", {});
    if (listed.status !== "succeeded") throw new Error(`extension.list failed: ${JSON.stringify(listed)}`);
    const exts = (listed.output as { extensions: { name: string; status: string; digest?: string }[] }).extensions;
    const kitty = exts.find((e) => e.name === "kitty");
    if (!kitty) throw new Error("kitty extension not discovered");
    if (kitty.status !== "loaded" && kitty.digest) {
      const trusted = await call(actorForSetup, "sandbox.trust", { digest: kitty.digest });
      if (trusted.status !== "succeeded") throw new Error(`sandbox.trust failed: ${JSON.stringify(trusted)}`);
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
        if (r.status !== "succeeded") throw new Error(`seed ${id} failed: ${JSON.stringify(r)}`);
      }
    }

    return { root, url, call, stop: cleanup };
  } catch (err) {
    await cleanup();
    throw err;
  }
}
