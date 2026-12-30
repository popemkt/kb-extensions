import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { NodeId, Person, PropValue } from "kb-ext-sdk";
import { invokeAction, useActionAvailable, useNode, useQuery } from "kb-ext-sdk/page";
import { KITTY_REFUSAL_PREFIX } from "../guard.ts";
import { callerMemberIdFor, isKnownPerson } from "../identity.ts";
import {
  decodeExpense,
  decodeGroup,
  decodeMember,
  nodeHasTag,
  type RawNodeLike,
} from "../ledger.ts";
import {
  KITTY_TAGS,
  type KittyExpense,
  type KittyGroup,
  type KittyMember,
} from "../schema.ts";

/** Tiny shared event bus so opening a group/expense in GroupPage scopes the Kitty Dock too. */
interface KittyUiFocus {
  readonly groupId: NodeId | null;
  readonly expenseId: NodeId | null;
}

let currentFocus: KittyUiFocus = { groupId: null, expenseId: null };
const listeners = new Set<(next: KittyUiFocus) => void>();

export function setKittyUiFocus(next: Partial<KittyUiFocus>): void {
  currentFocus = { ...currentFocus, ...next };
  for (const fn of listeners) fn(currentFocus);
}

export function useKittyUiFocus(): KittyUiFocus {
  const [focus, setFocus] = useState<KittyUiFocus>(currentFocus);
  useEffect(() => {
    listeners.add(setFocus);
    return () => {
      listeners.delete(setFocus);
    };
  }, []);
  return focus;
}

function flattenTree(raw: unknown, out: Map<NodeId, RawNodeLike> = new Map()): RawNodeLike | null {
  if (typeof raw !== "object" || raw === null) return null;
  const rec = raw as Record<string, unknown>;
  if (typeof rec["id"] !== "string" || rec["missing"] === true) return null;
  const id = rec["id"];
  const text = typeof rec["text"] === "string" ? rec["text"] : "";
  const props =
    typeof rec["props"] === "object" && rec["props"] !== null
      ? (rec["props"] as Record<NodeId, PropValue[]>)
      : {};
  const rawChildren = Array.isArray(rec["children"]) ? rec["children"] : [];
  const childIds: NodeId[] = [];
  for (const child of rawChildren) {
    if (typeof child === "string") {
      childIds.push(child);
    } else if (typeof child === "object" && child !== null) {
      const cRec = child as Record<string, unknown>;
      if (typeof cRec["id"] === "string") {
        childIds.push(cRec["id"]);
        flattenTree(child, out);
      }
    }
  }
  const node: RawNodeLike = { id, text, props, children: childIds };
  out.set(id, node);
  return node;
}

const GROUPS_QUERY = `[:find ?id ?text :where [?t :node/id "${KITTY_TAGS.group}"] [?g :f/sys.f.type ?t] [?g :node/id ?id] [?g :node/text ?text]]`;

export function useKittyGroups(): readonly { readonly id: NodeId; readonly name: string }[] {
  const { rows } = useQuery(GROUPS_QUERY);
  return useMemo(() => {
    if (!rows) return [];
    return rows
      .filter((r): r is [string, string] => typeof r[0] === "string")
      .map(([id, text]) => ({ id, name: typeof text === "string" && text ? text : id }))
      .sort((a, b) => a.name.localeCompare(b.name));
  }, [rows]);
}

export interface KittyGroupData {
  readonly group: KittyGroup | null;
  readonly members: readonly KittyMember[];
  readonly expenses: readonly KittyExpense[];
  readonly callerMemberId: NodeId | null;
  readonly claimedSelfMemberId: NodeId | null;
  readonly showClaimLine: boolean;
  readonly loading: boolean;
  readonly refresh: () => void;
}

export function useKittyGroupData(groupId: NodeId | null | undefined): KittyGroupData {
  const liveGroupNode = useNode(groupId ?? undefined);
  const watchExpensesEdn = groupId
    ? `[:find ?id ?text ?amt ?voided ?payer ?cat :where [?g :node/id ${JSON.stringify(groupId)}] [?g :node/child ?e] [?e :node/id ?id] [?e :node/text ?text] [?e :f/kitty.f.amount ?amt] [?e :f/kitty.f.voided ?voided] [?e :f/kitty.f.payer ?payer] [?e :f/kitty.f.category ?cat]]`
    : null;
  const watchSubNodesEdn = groupId
    ? `[:find ?cid :where [?g :node/id ${JSON.stringify(groupId)}] [?g :node/child ?e] [?e :node/child ?c] [?c :node/id ?cid]]`
    : null;
  const watchMembersEdn = groupId
    ? `[:find ?mid ?text ?pid :where [?g :node/id ${JSON.stringify(groupId)}] [?g :f/kitty.f.members ?m] [?m :node/id ?mid] [?m :node/text ?text] [?m :f/kitty.f.personId ?pid]]`
    : null;

  const { rows: expRows } = useQuery(watchExpensesEdn);
  const { rows: subRows } = useQuery(watchSubNodesEdn);
  const { rows: memberRows } = useQuery(watchMembersEdn);

  const [tick, setTick] = useState(0);
  const refresh = useCallback(() => setTick((t) => t + 1), []);

  const [state, setState] = useState<Omit<KittyGroupData, "refresh">>({
    group: null,
    members: [],
    expenses: [],
    callerMemberId: null,
    claimedSelfMemberId: null,
    showClaimLine: false,
    loading: Boolean(groupId),
  });

  const liveKey = useMemo(
    () =>
      JSON.stringify({
        groupId,
        text: liveGroupNode?.text,
        children: liveGroupNode?.children,
        props: liveGroupNode?.props,
        expCount: expRows?.length ?? 0,
        expSig: expRows,
        subCount: subRows?.length ?? 0,
        memberSig: memberRows,
        tick,
      }),
    [groupId, liveGroupNode, expRows, subRows, memberRows, tick],
  );

  useEffect(() => {
    if (!groupId) {
      setState({
        group: null,
        members: [],
        expenses: [],
        callerMemberId: null,
        claimedSelfMemberId: null,
        showClaimLine: false,
        loading: false,
      });
      return;
    }
    let cancelled = false;
    void (async () => {
      const [groupRes, whoamiRes] = await Promise.all([
        invokeAction("node.get", { id: groupId, depth: 2 }),
        invokeAction("ext.kitty.whoami", { groupId }),
      ]);
      if (cancelled) return;
      if (groupRes.status !== "succeeded") {
        setState((prev) => ({ ...prev, loading: false }));
        return;
      }
      const map = new Map<NodeId, RawNodeLike>();
      const root = flattenTree((groupRes.output as { readonly node?: unknown } | null)?.node, map);
      if (root === null) {
        setState((prev) => ({ ...prev, loading: false }));
        return;
      }
      const group = decodeGroup(root);

      const memberResults = await Promise.all(
        group.memberIds.map((mid) => invokeAction("node.get", { id: mid, depth: 0 })),
      );
      if (cancelled) return;

      const members: KittyMember[] = [];
      for (const mr of memberResults) {
        if (mr.status === "succeeded") {
          const mNode = flattenTree((mr.output as { readonly node?: unknown } | null)?.node);
          if (mNode !== null) members.push(decodeMember(mNode));
        }
      }
      const memberNames = new Map(members.map((m) => [m.id, m.name]));
      const expenses: KittyExpense[] = [];
      for (const childId of root.children) {
        const child = map.get(childId);
        if (child !== undefined && nodeHasTag(child, KITTY_TAGS.expense)) {
          const exp = decodeExpense(
            child,
            group.id,
            (id) => map.get(id),
            (id) => memberNames.get(id),
          );
          if (exp !== null) expenses.push(exp);
        }
      }

      const w =
        whoamiRes.status === "succeeded"
          ? (whoamiRes.output as { readonly person?: Person | null; readonly member?: KittyMember | null } | null)
          : null;
      const known = isKnownPerson(w?.person);
      const callerMemberId = callerMemberIdFor(w?.person, w?.member, members);
      const claimedSelfMemberId = known ? callerMemberId : null;

      setState({
        group,
        members,
        expenses,
        callerMemberId,
        claimedSelfMemberId,
        showClaimLine: known && callerMemberId === null,
        loading: false,
      });
    })();
    return () => {
      cancelled = true;
    };
  }, [groupId, liveKey]);

  return { ...state, refresh };
}

export function useKittyIdentityActions(groupId: NodeId | null | undefined, refresh: () => void, onToast?: (text: string, act?: string, go?: () => void) => void) {
  const [claiming, setClaiming] = useState(false);
  const run = async (id: string, input: Record<string, unknown>, onOk: (out: Record<string, unknown>) => void) => {
    if (!groupId || claiming) return;
    setClaiming(true);
    try {
      const r = await invokeAction(id, input);
      refresh();
      if (r.status === "succeeded") onOk((r.output ?? {}) as Record<string, unknown>);
      else onToast?.(r.message.replace(KITTY_REFUSAL_PREFIX, "").trim() || r.message);
    } finally { setClaiming(false); }
  };
  const unclaim = () => run("ext.kitty.unclaim", { groupId }, (out) => {
    const ids = Array.isArray(out["memberIds"]) ? out["memberIds"].filter((x): x is NodeId => typeof x === "string") : [];
    onToast?.("Link removed.", ids.length === 1 ? "Undo" : undefined, ids.length === 1 ? () => void claim(ids[0]) : undefined);
  });
  const claim = (memberId?: NodeId) => run("ext.kitty.claim", memberId !== undefined ? { groupId, memberId } : { groupId }, (out) =>
    onToast?.(`You’re ${typeof out["memberName"] === "string" ? out["memberName"] : "linked"} here.`, "Not me", () => void unclaim()));
  return { claiming, claim, unclaim };
}

/**
 * What Kitty has open in a group was read for who you were there. Once you were a member and
 * that changes, `drop` it. While Kitty is `busy` this waits: a reply on its way is as old, and
 * belongs to the group it was sent from, also when you look at another one meanwhile.
 */
export function useDropWhenYouChange(groupId: NodeId | undefined, you: NodeId | null, open: boolean, busy: boolean, drop: () => void) {
  const readFor = useRef<{ readonly groupId: NodeId | undefined; readonly you: NodeId } | null>(null);
  const wasBusy = useRef(false);
  useEffect(() => {
    const sent = busy && !wasBusy.current;
    wasBusy.current = busy;
    const inGroup = readFor.current?.groupId === groupId;
    if (!open && !busy) readFor.current = null;
    else if (readFor.current === null || (sent && !inGroup)) readFor.current = you === null ? null : { groupId, you };
    else if (!busy && inGroup && readFor.current.you !== you) drop();
  }, [groupId, you, open, busy]);
}

export function useKittyAiAvailable(): boolean | null {
  return useActionAvailable("ext.agent.complete");
}
