import { describe, expect, test } from "bun:test";
import type { ActionReceipt } from "kb-ext-sdk";
import { KITTY_TAGS } from "../../extensions/kitty/kitty/model.ts";
import {
  GROUP_BATCH_SIZE,
  VISIBLE_GROUP_LIMIT,
  activeNodeIdFromPath,
  createKittyGroup,
  nodeHref,
  openGroupNode,
  parseKittyGroupRows,
  queryErrorMessage,
  visibleSidebarGroups,
  type InvokeActionFn,
} from "../../extensions/kitty/kitty/ui/sidebar.ts";

const ok = (output: unknown): ActionReceipt => ({ id: "r.1", action: "test", status: "succeeded", output });
const fail = (message: string): ActionReceipt => ({ id: "r.2", action: "test", status: "failed", code: "refused", message });

describe("Kitty sidebar helpers", () => {
  test("parses, trims, deduplicates, falls back to Untitled group, and sorts deterministically", () => {
    expect(parseKittyGroupRows(null)).toEqual([]);
    expect(parseKittyGroupRows([])).toEqual([]);
    expect(
      parseKittyGroupRows([
        ["g.2", "  tokyo 2026  "],
        ["g.1", "Berlin"],
        ["g.3", "   "],
        ["g.4", "berlin"],
        ["g.2", "Tokyo 2026"],
        [123, "Ignored"],
        ["", "Ignored"],
      ]),
    ).toEqual([
      { id: "g.1", name: "Berlin" },
      { id: "g.4", name: "berlin" },
      { id: "g.2", name: "Tokyo 2026" },
      { id: "g.3", name: "Untitled group" },
    ]);
  });

  test("bounds large lists in batches while keeping a deep active group visible", () => {
    const groups = Array.from({ length: 35 }, (_, i) => ({
      id: `g.${String(i + 1).padStart(2, "0")}`,
      name: `Group ${String(i + 1).padStart(2, "0")}`,
    }));

    expect(visibleSidebarGroups(groups, "g.02", VISIBLE_GROUP_LIMIT, GROUP_BATCH_SIZE)).toMatchObject({
      hiddenCount: 27,
      nextBatch: 20,
      canCollapse: false,
    });

    const deep = visibleSidebarGroups(groups, "g.30", VISIBLE_GROUP_LIMIT, GROUP_BATCH_SIZE);
    expect(deep.visible).toHaveLength(9);
    expect(deep.visible.at(-1)?.id).toBe("g.30");
    expect(deep.hiddenCount).toBe(26);

    const expanded = visibleSidebarGroups(groups, "g.02", VISIBLE_GROUP_LIMIT + GROUP_BATCH_SIZE, GROUP_BATCH_SIZE);
    expect(expanded.visible).toHaveLength(28);
    expect(expanded.hiddenCount).toBe(7);
    expect(expanded.nextBatch).toBe(7);
    expect(expanded.canCollapse).toBe(true);

    expect(visibleSidebarGroups(groups.slice(0, 3), null)).toMatchObject({ hiddenCount: 0, canCollapse: false });
  });

  test("matches documented /node/<id> paths and surfaces query errors", () => {
    expect(nodeHref("g.a/b")).toBe("/node/g.a%2Fb");
    expect(activeNodeIdFromPath("/node/g.trip")).toBe("g.trip");
    expect(activeNodeIdFromPath("/node/g.trip/sys.view.outline.list")).toBe("g.trip");
    expect(activeNodeIdFromPath("/node/my%20group")).toBe("my group");
    expect(activeNodeIdFromPath("/")).toBeNull();
    expect(activeNodeIdFromPath("/outline/g.trip")).toBeNull();

    expect(queryErrorMessage(null, false)).toBeNull();
    expect(queryErrorMessage("syntax error", false)).toBe("syntax error");
    expect(queryErrorMessage(null, true)).toContain("timed out");
  });

  test("openGroupNode invokes ui.navigate and reports refusal or thrown errors", async () => {
    const calls: unknown[][] = [];
    const invoke: InvokeActionFn = async (id, input) => {
      calls.push([id, input]);
      return ok({ outcome: "applied" });
    };
    expect(await openGroupNode(invoke, "g.lisbon")).toEqual({ ok: true });
    expect(calls).toEqual([["ui.navigate", { node: "g.lisbon" }]]);

    expect(await openGroupNode(async () => ok({ outcome: "rejected", reason: "no node" }), "g.x")).toEqual({
      ok: false,
      rejected: true,
      message: "no node",
    });
    expect(await openGroupNode(async () => { throw new Error("offline"); }, "g.x")).toEqual({
      ok: false,
      message: "offline",
    });
  });

  test("createKittyGroup creates #kitty-group, retries ui.navigate once on lag, and keeps errors visible", async () => {
    const calls: unknown[][] = [];
    let dismissed = 0;
    let navCount = 0;
    const invoke: InvokeActionFn = async (id, input) => {
      calls.push([id, input]);
      if (id === "node.add") return ok({ id: "g.new" });
      navCount += 1;
      return ok(navCount === 1 ? { outcome: "rejected", reason: "no node g.new" } : { outcome: "applied" });
    };

    expect(await createKittyGroup(invoke, { onNavigated: () => { dismissed += 1; }, retryDelayMs: 1 })).toEqual({ ok: true });
    expect(dismissed).toBe(1);
    expect(calls).toEqual([
      ["node.add", { text: "New group", parent: null, tags: [KITTY_TAGS.group] }],
      ["ui.navigate", { node: "g.new" }],
      ["ui.navigate", { node: "g.new" }],
    ]);

    expect(await createKittyGroup(async () => fail("Denied"), { onNavigated: () => { dismissed += 1; } })).toEqual({
      ok: false,
      message: "Denied",
    });
    expect(await createKittyGroup(async () => { throw new Error("network"); }, { onNavigated: () => { dismissed += 1; } })).toEqual({
      ok: false,
      message: "network",
    });
    expect(dismissed).toBe(1);
  });
});
