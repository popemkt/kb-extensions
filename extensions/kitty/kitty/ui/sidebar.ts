import type { ActionReceipt, NodeId } from "kb-ext-sdk";
import { KITTY_TAGS } from "../model.ts";

export const VISIBLE_GROUP_LIMIT = 8;
export const GROUP_BATCH_SIZE = 20;
export const GROUPS_QUERY = `[:find ?id ?text :where [?t :node/id "${KITTY_TAGS.group}"] [?g :f/sys.f.type ?t] [?g :node/id ?id] [?g :node/text ?text]]`;

export interface KittySidebarGroup {
  readonly id: NodeId;
  readonly name: string;
}

export type InvokeActionFn = (
  id: string,
  input?: Readonly<Record<string, unknown>>,
) => Promise<ActionReceipt>;

export type ActionOutcome =
  | { readonly ok: true }
  | { readonly ok: false; readonly message: string; readonly rejected?: boolean };

export function parseKittyGroupRows(
  rows: readonly (readonly unknown[])[] | null,
): readonly KittySidebarGroup[] {
  if (rows === null) return [];
  const byId = new Map<NodeId, string>();
  for (const row of rows) {
    const id = row[0];
    if (typeof id !== "string" || id.length === 0) continue;
    const text = typeof row[1] === "string" ? row[1].trim() : "";
    byId.set(id, text || "Untitled group");
  }
  return Array.from(byId.entries(), ([id, name]) => ({ id, name })).sort(
    (a, b) =>
      a.name.localeCompare(b.name, undefined, { sensitivity: "base" }) || a.id.localeCompare(b.id),
  );
}

export function visibleSidebarGroups(
  groups: readonly KittySidebarGroup[],
  activeId: NodeId | null,
  limit = VISIBLE_GROUP_LIMIT,
  batchSize = GROUP_BATCH_SIZE,
) {
  const cap = Math.max(VISIBLE_GROUP_LIMIT, limit);
  if (groups.length <= cap) {
    return {
      visible: groups,
      hiddenCount: 0,
      nextBatch: 0,
      canCollapse: cap > VISIBLE_GROUP_LIMIT && groups.length > VISIBLE_GROUP_LIMIT,
    };
  }
  let activeBelow: KittySidebarGroup | undefined;
  if (activeId !== null) {
    for (let i = cap; i < groups.length; i++) {
      if (groups[i]?.id === activeId) {
        activeBelow = groups[i];
        break;
      }
    }
  }
  const visible = activeBelow ? [...groups.slice(0, cap), activeBelow] : groups.slice(0, cap);
  const hiddenCount = groups.length - visible.length;
  return {
    visible,
    hiddenCount,
    nextBatch: Math.min(batchSize, hiddenCount),
    canCollapse: cap > VISIBLE_GROUP_LIMIT,
  };
}

export const nodeHref = (id: NodeId): string => `/node/${encodeURIComponent(id)}`;

export function activeNodeIdFromPath(pathname: string): NodeId | null {
  const match = /^\/node\/([^/]+)(?:\/[^/]+)?\/?$/.exec(pathname);
  if (match?.[1] === undefined) return null;
  try {
    return decodeURIComponent(match[1]);
  } catch {
    return match[1];
  }
}

export function queryErrorMessage(error: string | null, overBudget: boolean): string | null {
  if (error !== null && error.trim().length > 0) return error;
  return overBudget ? "Could not load groups (query timed out)" : null;
}

const errorText = (err: unknown, fallback: string): string =>
  err instanceof Error && err.message.trim().length > 0 ? err.message : fallback;

export async function openGroupNode(
  invoke: InvokeActionFn,
  id: NodeId,
  openInNewTab = false,
): Promise<ActionOutcome> {
  if (openInNewTab) {
    if (typeof window !== "undefined") window.open(nodeHref(id), "_blank", "noopener,noreferrer");
    return { ok: true };
  }
  try {
    const receipt = await invoke("ui.navigate", { node: id });
    if (receipt.status !== "succeeded") {
      return { ok: false, message: receipt.message || "Could not open group" };
    }
    const out = receipt.output as { readonly outcome?: unknown; readonly reason?: unknown } | null;
    if (out?.outcome === "rejected") {
      return {
        ok: false,
        rejected: true,
        message: typeof out.reason === "string" && out.reason ? out.reason : "Could not open group",
      };
    }
    if (out?.outcome === "no-tab" || out?.outcome === "timed-out") {
      return { ok: false, message: `Navigation ${out.outcome}` };
    }
    return { ok: true };
  } catch (err) {
    return { ok: false, message: errorText(err, "Could not open group") };
  }
}

export async function createKittyGroup(
  invoke: InvokeActionFn,
  options?: { readonly onNavigated?: () => void; readonly retryDelayMs?: number },
): Promise<ActionOutcome> {
  let added: ActionReceipt;
  try {
    added = await invoke("node.add", { text: "New group", parent: null, tags: [KITTY_TAGS.group] });
  } catch (err) {
    return { ok: false, message: errorText(err, "Could not create group") };
  }
  if (added.status !== "succeeded") {
    return { ok: false, message: added.message || "Could not create group" };
  }
  const createdId = (added.output as { readonly id?: unknown } | null)?.id;
  if (typeof createdId !== "string" || createdId.length === 0) {
    return { ok: false, message: "Created group returned no node id" };
  }
  let nav = await openGroupNode(invoke, createdId, false);
  if (!nav.ok && nav.rejected) {
    await new Promise((r) => setTimeout(r, options?.retryDelayMs ?? 80));
    nav = await openGroupNode(invoke, createdId, false);
  }
  if (nav.ok) options?.onNavigated?.();
  return nav;
}
