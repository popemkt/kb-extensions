import type { NodeId } from "kb-ext-sdk";

export const VISIBLE_GROUP_LIMIT = 8;

export interface KittySidebarGroup {
  readonly id: NodeId;
  readonly name: string;
}

/**
 * Normalize live Datalog `[?id ?text]` rows for `#kitty-group` nodes:
 * trims names, falls back to "Untitled group" when blank, deduplicates by id,
 * and sorts alphabetically with a deterministic id tie-breaker.
 */
export function parseKittyGroupRows(
  rows: readonly (readonly unknown[])[] | null,
): readonly KittySidebarGroup[] {
  if (rows === null) return [];
  const byId = new Map<NodeId, string>();
  for (const row of rows) {
    const id = row[0];
    if (typeof id !== "string" || id.length === 0) continue;
    const rawText = row[1];
    const trimmed = typeof rawText === "string" ? rawText.trim() : "";
    byId.set(id, trimmed.length > 0 ? trimmed : "Untitled group");
  }
  return Array.from(byId.entries(), ([id, name]) => ({ id, name })).sort(
    (a, b) =>
      a.name.localeCompare(b.name, undefined, { sensitivity: "base" }) || a.id.localeCompare(b.id),
  );
}

export interface VisibleSidebarGroups {
  readonly visible: readonly KittySidebarGroup[];
  readonly hiddenCount: number;
  readonly expanded: boolean;
}

/**
 * Cap the initial list when a store has many groups so the sidebar stays tidy,
 * while always keeping the currently open group visible in place.
 */
export function visibleSidebarGroups(
  groups: readonly KittySidebarGroup[],
  activeId: NodeId | null,
  showAll: boolean,
  limit: number = VISIBLE_GROUP_LIMIT,
): VisibleSidebarGroups {
  if (groups.length <= limit) {
    return { visible: groups, hiddenCount: 0, expanded: false };
  }
  if (showAll) {
    return { visible: groups, hiddenCount: 0, expanded: true };
  }
  const head = groups.slice(0, limit);
  const activeGroup =
    activeId === null
      ? undefined
      : groups.slice(limit).find((group) => group.id === activeId);
  const visible = activeGroup === undefined ? head : [...head, activeGroup];
  return {
    visible,
    hiddenCount: groups.length - visible.length,
    expanded: false,
  };
}

/** Canonical kb path for opening a node in its default view (`/node/<id>`). */
export function nodeHref(id: NodeId): string {
  return `/node/${encodeURIComponent(id)}`;
}

function safeDecode(segment: string): string {
  try {
    return decodeURIComponent(segment);
  } catch {
    return segment;
  }
}

export interface RouteLike {
  readonly view?: { readonly id?: string } | null;
  readonly params?: unknown;
}

/**
 * Determine which node id the current page stands at, from kb's matched route
 * (`layout.node`) or the address bar (`/node/<id>[/<view>]` or outline zoom
 * `/outline/<id>`).
 */
export function activeNodeIdFromRoute(
  route: RouteLike | null,
  pathname?: string,
): NodeId | null {
  if (route?.view?.id === "layout.node" && typeof route.params === "object" && route.params !== null) {
    const node = (route.params as { readonly node?: unknown }).node;
    if (typeof node === "string" && node.length > 0) return node;
  }
  const path =
    pathname ?? (typeof window !== "undefined" ? window.location.pathname || "/" : "");
  const nodeMatch = /^\/node\/([^/]+)(?:\/[^/]+)?\/?$/.exec(path);
  if (nodeMatch?.[1] !== undefined) {
    return safeDecode(nodeMatch[1]);
  }
  const outlineMatch = /^(?:\/o\/[^/]+)?\/outline\/([^/]+)\/?$/.exec(path);
  if (outlineMatch?.[1] !== undefined) {
    return safeDecode(outlineMatch[1]);
  }
  return null;
}

/**
 * Navigate kb's focused pane to `/node/<id>` the same way kb's router does:
 * push a history entry carrying `kbPathIndex` / `kbPushedAt` and dispatch
 * `popstate` so kb's `subscribePath` listeners update the pane and Back/Forward
 * state without a page reload. With `openInNewTab`, open `/node/<id>` in a new
 * browser tab (matching ⌘-click / Ctrl-click in kb's sidebar).
 */
export function navigateToNode(id: NodeId, openInNewTab = false): boolean {
  if (typeof window === "undefined") return false;
  const to = nodeHref(id);
  if (openInNewTab) {
    window.open(to, "_blank", "noopener,noreferrer");
    return true;
  }
  const current = `${window.location.pathname || "/"}${window.location.search}${window.location.hash}`;
  if (current === to) return false;
  const rawState: unknown = window.history.state;
  const prevIdx =
    typeof rawState === "object" &&
    rawState !== null &&
    "kbPathIndex" in rawState &&
    typeof (rawState as { readonly kbPathIndex?: unknown }).kbPathIndex === "number" &&
    Number.isSafeInteger((rawState as { readonly kbPathIndex: number }).kbPathIndex) &&
    (rawState as { readonly kbPathIndex: number }).kbPathIndex >= 0
      ? (rawState as { readonly kbPathIndex: number }).kbPathIndex
      : 0;
  const nextState = { kbPushedAt: Date.now(), kbPathIndex: prevIdx + 1 };
  window.history.pushState(nextState, "", to);
  const popEvent =
    typeof PopStateEvent === "function"
      ? new PopStateEvent("popstate", { state: nextState })
      : new Event("popstate");
  window.dispatchEvent(popEvent);
  return true;
}

/**
 * Move keyboard focus across buttons inside the Kitty sidebar section with
 * ArrowUp / ArrowDown / Home / End, complementing standard Tab navigation.
 */
export function handleSidebarSectionKeyDown(
  event: Pick<KeyboardEvent, "key" | "preventDefault" | "target">,
  container: ParentNode | null,
): boolean {
  if (container === null) return false;
  if (
    event.key !== "ArrowDown" &&
    event.key !== "ArrowUp" &&
    event.key !== "Home" &&
    event.key !== "End"
  ) {
    return false;
  }
  const buttons = Array.from(
    container.querySelectorAll<HTMLButtonElement>("button:not(:disabled)"),
  );
  if (buttons.length === 0) return false;
  const currentIdx = buttons.indexOf(event.target as HTMLButtonElement);
  if (currentIdx === -1) return false;
  let nextIdx = currentIdx;
  if (event.key === "ArrowDown") nextIdx = (currentIdx + 1) % buttons.length;
  else if (event.key === "ArrowUp") nextIdx = (currentIdx - 1 + buttons.length) % buttons.length;
  else if (event.key === "Home") nextIdx = 0;
  else if (event.key === "End") nextIdx = buttons.length - 1;
  event.preventDefault();
  buttons[nextIdx]?.focus();
  return true;
}
