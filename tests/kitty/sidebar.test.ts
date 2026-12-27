import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { Window } from "happy-dom";
import {
  VISIBLE_GROUP_LIMIT,
  activeNodeIdFromRoute,
  handleSidebarSectionKeyDown,
  navigateToNode,
  nodeHref,
  parseKittyGroupRows,
  visibleSidebarGroups,
} from "../../extensions/kitty/kitty/ui/sidebar.ts";

describe("Kitty sidebar group normalization and truncation", () => {
  test("parses, trims, deduplicates, falls back to Untitled group, and sorts deterministically", () => {
    expect(parseKittyGroupRows(null)).toEqual([]);
    expect(parseKittyGroupRows([])).toEqual([]);

    const groups = parseKittyGroupRows([
      ["g.2", "  tokyo 2026  "],
      ["g.1", "Berlin"],
      ["g.3", "   "],
      ["g.4", "berlin"],
      ["g.2", "Tokyo 2026"],
      [123, "Ignored non-string id"],
      ["", "Ignored empty id"],
    ]);

    expect(groups).toEqual([
      { id: "g.1", name: "Berlin" },
      { id: "g.4", name: "berlin" },
      { id: "g.2", name: "Tokyo 2026" },
      { id: "g.3", name: "Untitled group" },
    ]);
  });

  test("caps many groups cleanly while keeping the active group visible and Show fewer working", () => {
    const groups = Array.from({ length: 12 }, (_, i) => ({
      id: `g.${String(i + 1).padStart(2, "0")}`,
      name: `Group ${String(i + 1).padStart(2, "0")}`,
    }));

    // Collapsed with no active group beyond limit
    const collapsed = visibleSidebarGroups(groups, "g.02", false, VISIBLE_GROUP_LIMIT);
    expect(collapsed.visible).toHaveLength(VISIBLE_GROUP_LIMIT);
    expect(collapsed.hiddenCount).toBe(4);
    expect(collapsed.expanded).toBe(false);

    // Collapsed with active group beyond limit keeps active group visible
    const withDeepActive = visibleSidebarGroups(groups, "g.11", false, VISIBLE_GROUP_LIMIT);
    expect(withDeepActive.visible).toHaveLength(VISIBLE_GROUP_LIMIT + 1);
    expect(withDeepActive.visible.some((g) => g.id === "g.11")).toBe(true);
    expect(withDeepActive.hiddenCount).toBe(3);
    expect(withDeepActive.expanded).toBe(false);

    // Expanded shows all groups and allows collapsing back
    const expanded = visibleSidebarGroups(groups, "g.11", true, VISIBLE_GROUP_LIMIT);
    expect(expanded.visible).toHaveLength(12);
    expect(expanded.hiddenCount).toBe(0);
    expect(expanded.expanded).toBe(true);

    // Small list never truncates
    const small = visibleSidebarGroups(groups.slice(0, 3), null, false, VISIBLE_GROUP_LIMIT);
    expect(small.visible).toHaveLength(3);
    expect(small.hiddenCount).toBe(0);
    expect(small.expanded).toBe(false);
  });
});

describe("Kitty sidebar route matching and navigation", () => {
  const GLOBALS = ["window", "document", "PopStateEvent", "Event"] as const;
  const g = globalThis as unknown as Record<string, unknown>;
  const saved = GLOBALS.map((name) => g[name]);
  let dom: Window;

  beforeEach(() => {
    dom = new Window({ url: "http://localhost:3100/" });
    g["window"] = dom;
    g["document"] = dom.document;
    g["PopStateEvent"] = dom.PopStateEvent;
    g["Event"] = dom.Event;
  });

  afterEach(async () => {
    await dom.happyDOM.close();
    for (const [idx, name] of GLOBALS.entries()) g[name] = saved[idx];
  });

  test("extracts active node id from layout.node route, /node/<id>, and /outline/<id>", () => {
    expect(activeNodeIdFromRoute({ view: { id: "layout.node" }, params: { node: "g.trip" } })).toBe(
      "g.trip",
    );
    expect(activeNodeIdFromRoute(null, "/node/g.trip")).toBe("g.trip");
    expect(activeNodeIdFromRoute(null, "/node/g.trip/sys.view.outline.list")).toBe("g.trip");
    expect(activeNodeIdFromRoute(null, "/node/my%20group")).toBe("my group");
    expect(activeNodeIdFromRoute(null, "/outline/g.trip")).toBe("g.trip");
    expect(activeNodeIdFromRoute(null, "/o/onto.1/outline/g.trip")).toBe("g.trip");
    expect(activeNodeIdFromRoute({ view: { id: "layout.home" }, params: {} }, "/")).toBeNull();
    expect(activeNodeIdFromRoute(null, "/graph")).toBeNull();
  });

  test("navigateToNode pushes kb history state and notifies popstate listeners", () => {
    expect(nodeHref("g.a/b")).toBe("/node/g.a%2Fb");

    const seen: string[] = [];
    dom.addEventListener("popstate", () => {
      seen.push(dom.location.pathname);
    });

    expect(navigateToNode("g.lisbon")).toBe(true);
    expect(dom.location.pathname).toBe("/node/g.lisbon");
    expect(seen).toEqual(["/node/g.lisbon"]);
    expect(dom.history.state).toMatchObject({ kbPathIndex: 1 });
    expect(typeof (dom.history.state as { kbPushedAt?: unknown }).kbPushedAt).toBe("number");

    // Clicking the already-open group is a no-op
    expect(navigateToNode("g.lisbon")).toBe(false);
    expect(seen).toEqual(["/node/g.lisbon"]);

    // Navigating to a second group increments kbPathIndex
    expect(navigateToNode("g.tokyo")).toBe(true);
    expect(dom.location.pathname).toBe("/node/g.tokyo");
    expect(dom.history.state).toMatchObject({ kbPathIndex: 2 });
    expect(seen).toEqual(["/node/g.lisbon", "/node/g.tokyo"]);
  });

  test("navigateToNode opens a new tab on modifier-click without mutating current path", () => {
    const opened: unknown[][] = [];
    (dom as unknown as { open: (...args: unknown[]) => null }).open = (...args: unknown[]) => {
      opened.push(args);
      return null;
    };

    expect(navigateToNode("g.lisbon", true)).toBe(true);
    expect(dom.location.pathname).toBe("/");
    expect(opened).toEqual([["/node/g.lisbon", "_blank", "noopener,noreferrer"]]);
  });

  test("handleSidebarSectionKeyDown cycles focus with ArrowDown, ArrowUp, Home, and End", () => {
    dom.document.body.innerHTML = `
      <div id="sb">
        <button id="b0" type="button">Kitty</button>
        <button id="b1" type="button">Berlin</button>
        <button id="b2" type="button" disabled>Creating…</button>
        <button id="b3" type="button">Tokyo</button>
      </div>
    `;
    const container = dom.document.getElementById("sb");
    const b0 = dom.document.getElementById("b0") as unknown as HTMLButtonElement;
    const b1 = dom.document.getElementById("b1") as unknown as HTMLButtonElement;
    const b3 = dom.document.getElementById("b3") as unknown as HTMLButtonElement;

    b0.focus();
    const fire = (key: string, target: HTMLButtonElement) => {
      let prevented = false;
      const handled = handleSidebarSectionKeyDown(
        {
          key,
          target,
          preventDefault: () => {
            prevented = true;
          },
        },
        container,
      );
      return { handled, prevented };
    };

    expect(fire("ArrowDown", b0)).toEqual({ handled: true, prevented: true });
    expect(dom.document.activeElement).toBe(b1);

    // Skips disabled button b2
    expect(fire("ArrowDown", b1)).toEqual({ handled: true, prevented: true });
    expect(dom.document.activeElement).toBe(b3);

    // Wraps around to b0
    expect(fire("ArrowDown", b3)).toEqual({ handled: true, prevented: true });
    expect(dom.document.activeElement).toBe(b0);

    // ArrowUp wraps to last enabled button b3
    expect(fire("ArrowUp", b0)).toEqual({ handled: true, prevented: true });
    expect(dom.document.activeElement).toBe(b3);

    // Home and End jump to first and last
    expect(fire("Home", b3)).toEqual({ handled: true, prevented: true });
    expect(dom.document.activeElement).toBe(b0);
    expect(fire("End", b0)).toEqual({ handled: true, prevented: true });
    expect(dom.document.activeElement).toBe(b3);

    // Unrelated key is ignored
    expect(fire("Enter", b3)).toEqual({ handled: false, prevented: false });
  });
});
