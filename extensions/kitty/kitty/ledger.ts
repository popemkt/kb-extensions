import type { NodeId, PropValue } from "kb-ext-sdk";
import { computeWeightedShares, convertMinorUnits, formatMinor, fromMinorUnits } from "./money.ts";
import {
  KITTY_FIELDS,
  KITTY_TAGS,
  LEDGER_FIELDS,
  type DraftShareSpec,
  type EditKind,
  type EditVia,
  type ExpenseCategory,
  type ExpenseKind,
  type ExpenseStatus,
  type ExpenseVia,
  type FxRateSource,
  type KittyEditChange,
  type KittyEditRecord,
  type KittyExpense,
  type KittyGroup,
  type KittyMember,
  type KittyReceiptItem,
  type KittyShare,
} from "./model.ts";

export interface RawNodeLike {
  readonly id: NodeId;
  readonly text: string;
  readonly props: Readonly<Record<NodeId, readonly PropValue[]>>;
  readonly children: readonly NodeId[];
}

/** Generate a sortable unique ID for batch-created Kitty child nodes. */
export function makeKittyNodeId(prefix: string): NodeId {
  const ts = Date.now().toString(36).padStart(9, "0");
  const rand = Math.random().toString(36).slice(2, 10).padEnd(8, "0");
  return `kitty.${prefix}.${ts}${rand}`;
}

export function nodeHasTag(node: RawNodeLike | undefined, tagId: NodeId): boolean {
  if (node === undefined) return false;
  return (node.props["sys.f.type"] ?? []).some((v) => v.t === "ref" && v.v === tagId);
}

export function strPropOf(node: RawNodeLike | undefined, fieldId: NodeId): string | undefined {
  const v = node?.props[fieldId]?.[0];
  return v?.t === "str" ? v.v : undefined;
}

export function numPropOf(node: RawNodeLike | undefined, fieldId: NodeId): number | undefined {
  const v = node?.props[fieldId]?.[0];
  return v?.t === "num" ? v.v : undefined;
}

export function boolPropOf(node: RawNodeLike | undefined, fieldId: NodeId): boolean | undefined {
  const v = node?.props[fieldId]?.[0];
  return v?.t === "bool" ? v.v : undefined;
}

export function refPropOf(node: RawNodeLike | undefined, fieldId: NodeId): NodeId | undefined {
  const v = node?.props[fieldId]?.[0];
  return v?.t === "ref" ? v.v : undefined;
}

export function refListOf(node: RawNodeLike | undefined, fieldId: NodeId): NodeId[] {
  return (node?.props[fieldId] ?? [])
    .filter((v): v is { t: "ref"; v: NodeId } => v.t === "ref")
    .map((v) => v.v);
}

export function decodeGroup(node: RawNodeLike): KittyGroup {
  return {
    id: node.id,
    name: node.text || "Untitled group",
    dates: strPropOf(node, KITTY_FIELDS.dates) ?? "",
    currency: (strPropOf(node, KITTY_FIELDS.currency) ?? "EUR").toUpperCase(),
    memberIds: refListOf(node, KITTY_FIELDS.members),
  };
}

export function decodeMember(node: RawNodeLike): KittyMember {
  return {
    id: node.id,
    name: node.text || node.id,
    personId: strPropOf(node, KITTY_FIELDS.personId) ?? null,
    payHandle: strPropOf(node, KITTY_FIELDS.payHandle) ?? null,
  };
}

export function decodeShare(node: RawNodeLike): KittyShare | null {
  const memberId = refPropOf(node, KITTY_FIELDS.member);
  const amount = numPropOf(node, KITTY_FIELDS.shareAmount);
  if (memberId === undefined || amount === undefined) return null;
  return {
    id: node.id,
    expenseId: refPropOf(node, KITTY_FIELDS.expense) ?? null,
    memberId,
    weight: numPropOf(node, KITTY_FIELDS.weight) ?? null,
    exactAmount: numPropOf(node, KITTY_FIELDS.exactAmount) ?? null,
    amount,
  };
}

export function decodeReceiptItem(node: RawNodeLike): KittyReceiptItem {
  return {
    id: node.id,
    text: node.text,
    amount: numPropOf(node, KITTY_FIELDS.itemAmount) ?? 0,
    memberIds: refListOf(node, KITTY_FIELDS.itemMembers),
  };
}

export function decodeEditRecord(
  node: RawNodeLike,
  memberLookup: (id: NodeId) => string | undefined,
): KittyEditRecord {
  const whoId = refPropOf(node, KITTY_FIELDS.editWho) ?? null;
  const whoName =
    (whoId !== null ? memberLookup(whoId) : undefined) ??
    strPropOf(node, KITTY_FIELDS.editWhoName) ??
    "Unknown";
  const rawChanges = strPropOf(node, KITTY_FIELDS.editChanges) ?? "[]";
  let changes: KittyEditChange[] = [];
  try {
    const parsed = JSON.parse(rawChanges);
    if (Array.isArray(parsed)) {
      changes = parsed.filter(
        (c): c is KittyEditChange =>
          typeof c === "object" && c !== null && typeof (c as { field?: unknown }).field === "string",
      );
    }
  } catch {
    changes = [];
  }
  const viaRaw = strPropOf(node, KITTY_FIELDS.editVia);
  const via: EditVia =
    viaRaw === "agent" || viaRaw === "person" || viaRaw === "settle-up" ? viaRaw : "person";
  const kindRaw = strPropOf(node, KITTY_FIELDS.editKind);
  const kind: EditKind =
    kindRaw === "edit" || kindRaw === "revert" || kindRaw === "void" || kindRaw === "restore"
      ? kindRaw
      : "edit";
  return {
    id: node.id,
    summary: node.text,
    whoId,
    whoName,
    when: strPropOf(node, KITTY_FIELDS.editWhen) ?? "",
    via,
    changes,
    prompt: strPropOf(node, KITTY_FIELDS.editPrompt) ?? null,
    kind,
    revertsEditId: refPropOf(node, KITTY_FIELDS.revertsEdit) ?? null,
  };
}

/** Both the ledger and its write check classify a child in the same order. */
export function expenseRows(
  node: RawNodeLike,
  childLookup: (id: NodeId) => RawNodeLike | undefined,
  memberLookup: (id: NodeId) => string | undefined = () => undefined,
) {
  const shares: KittyShare[] = [];
  const items: KittyReceiptItem[] = [];
  const edits: KittyEditRecord[] = [];

  for (const childId of node.children) {
    const child = childLookup(childId);
    if (child === undefined) continue;
    if (nodeHasTag(child, KITTY_TAGS.share)) {
      const share = decodeShare(child);
      if (share !== null) shares.push(share);
    } else if (nodeHasTag(child, KITTY_TAGS.item)) {
      items.push(decodeReceiptItem(child));
    } else if (nodeHasTag(child, KITTY_TAGS.edit)) {
      edits.push(decodeEditRecord(child, memberLookup));
    }
  }

  return { shares, items, edits };
}

export function expenseStatusOf(node: RawNodeLike): ExpenseStatus {
  return strPropOf(node, KITTY_FIELDS.status) === "draft" ? "draft" : "confirmed";
}

export function decodeExpense(
  node: RawNodeLike,
  groupId: NodeId | null,
  childLookup: (id: NodeId) => RawNodeLike | undefined,
  memberLookup: (id: NodeId) => string | undefined,
): KittyExpense | null {
  const amount = numPropOf(node, KITTY_FIELDS.amount);
  const payerId = refPropOf(node, KITTY_FIELDS.payer);
  if (amount === undefined || payerId === undefined) return null;

  const { shares, items, edits } = expenseRows(node, childLookup, memberLookup);
  edits.sort((a, b) => b.when.localeCompare(a.when) || b.id.localeCompare(a.id));

  const catRaw = strPropOf(node, KITTY_FIELDS.category) ?? "Other";
  const category = (
    ["Food", "Transport", "Stay", "Groceries", "Fun", "Other", "Settle"].includes(catRaw)
      ? catRaw
      : "Other"
  ) as ExpenseCategory;
  const viaRaw = strPropOf(node, KITTY_FIELDS.via);
  const via: ExpenseVia =
    viaRaw === "chat" || viaRaw === "scan" || viaRaw === "voice" || viaRaw === "settle-up"
      ? viaRaw
      : "chat";
  const kindRaw = strPropOf(node, KITTY_FIELDS.kind);
  const kind: ExpenseKind = kindRaw === "transfer" ? "transfer" : "expense";
  const status = expenseStatusOf(node);

  const fxSourceRaw = strPropOf(node, KITTY_FIELDS.fxSource);
  const origCur = (strPropOf(node, KITTY_FIELDS.origCurrency) ?? "EUR").toUpperCase();
  const fxSource: FxRateSource =
    fxSourceRaw === "frankfurter" ||
    fxSourceRaw === "group-last" ||
    fxSourceRaw === "manual" ||
    fxSourceRaw === "same-currency"
      ? fxSourceRaw
      : (numPropOf(node, KITTY_FIELDS.fxRate) ?? 1) === 1
        ? "same-currency"
        : "manual";

  return {
    id: node.id,
    groupId,
    description: node.text || "Expense",
    date: strPropOf(node, KITTY_FIELDS.date) ?? "",
    amount,
    origAmount: numPropOf(node, KITTY_FIELDS.origAmount) ?? amount,
    origCurrency: origCur,
    fxRate: numPropOf(node, KITTY_FIELDS.fxRate) ?? 1,
    fxDate: strPropOf(node, KITTY_FIELDS.fxDate) ?? strPropOf(node, KITTY_FIELDS.date)?.slice(0, 10) ?? "",
    fxSource,
    payerId,
    category,
    via,
    kind,
    status,
    voided: boolPropOf(node, KITTY_FIELDS.voided) ?? false,
    receipt: strPropOf(node, KITTY_FIELDS.receipt) ?? null,
    createdById: refPropOf(node, KITTY_FIELDS.createdBy) ?? null,
    shares,
    items,
    edits,
  };
}

/** Collect the latest remembered FX rate for each "ORIG->BASE" pair across a group's expenses. */
export function rememberedFxRates(
  expenses: readonly KittyExpense[],
  baseCurrency: string,
): Record<string, { readonly rate: number; readonly date: string }> {
  const base = baseCurrency.toUpperCase();
  const out: Record<string, { readonly rate: number; readonly date: string }> = {};
  const sorted = [...expenses].sort((a, b) => b.date.localeCompare(a.date));
  for (const e of sorted) {
    if (e.voided || e.status !== "confirmed") continue;
    const orig = e.origCurrency.toUpperCase();
    if (orig === base) continue;
    const key = `${orig}->${base}`;
    if (out[key] === undefined && Number.isFinite(e.fxRate) && e.fxRate > 0) {
      out[key] = { rate: e.fxRate, date: e.fxDate || e.date.slice(0, 10) };
    }
  }
  return out;
}

export function formatChangeSummary(
  changes: readonly KittyEditChange[],
  members: readonly KittyMember[],
  currency: string,
): string {
  const nameOf = (id: unknown) =>
    members.find((m) => m.id === String(id))?.name ?? String(id);
  const formatShares = (val: unknown) => {
    if (typeof val !== "object" || val === null) return String(val);
    const entries = Object.entries(val as Record<string, number>);
    if (entries.length === 0) return "none";
    const total = entries.reduce((acc, [, w]) => acc + Number(w), 0);
    const equal = entries.every(([, w]) => w === entries[0]?.[1]);
    if (equal) return entries.map(([id]) => nameOf(id)).join(", ");
    return entries
      .map(([id, w]) => `${nameOf(id)} ${Math.round((Number(w) / total) * 100)}%`)
      .join(" · ");
  };

  return changes
    .map((c) => {
      if (c.field === "voided") return c.new === true ? "Voided" : "Restored";
      if (c.field === "amount") {
        return `Amount: ${formatMinor(Number(c.old), currency)} → ${formatMinor(Number(c.new), currency)}`;
      }
      if (c.field === "payerId") return `Paid by: ${nameOf(c.old)} → ${nameOf(c.new)}`;
      if (c.field === "category") {
        return `Category: #${String(c.old).toLowerCase()} → #${String(c.new).toLowerCase()}`;
      }
      if (c.field === "description") return `Name: “${String(c.old)}” → “${String(c.new)}”`;
      if (c.field === "date") return `Date: ${String(c.old)} → ${String(c.new)}`;
      if (c.field === "shares") return `Split: ${formatShares(c.old)} → ${formatShares(c.new)}`;
      return `${c.field}: ${String(c.old)} → ${String(c.new)}`;
    })
    .join("; ");
}

export interface BatchCallItem {
  readonly action: "node.add" | "node.update" | "node.delete";
  readonly input: Record<string, unknown>;
}

/**
 * Human-readable text for a `#kitty-share` row in plain kb outlines:
 * e.g. "Ana · €120.00" for equal splits, or "Ana · 2 shares · €180.00" when weighted.
 */
export function formatShareText(args: {
  readonly memberName: string;
  readonly amount: number;
  readonly currency: string;
  readonly weight?: number;
  readonly weighted?: boolean;
}): string {
  const formattedAmt = formatMinor(args.amount, args.currency);
  const weight = args.weight ?? 1;
  const showWeight = args.weighted === true || weight !== 1;
  if (showWeight) {
    const unit = weight === 1 ? "share" : "shares";
    return `${args.memberName} · ${weight} ${unit} · ${formattedAmt}`;
  }
  return `${args.memberName} · ${formattedAmt}`;
}

function isWeightedSplit(shares: readonly { readonly weight?: number | null }[]): boolean {
  return shares.some((s) => (s.weight ?? 1) !== 1);
}

const shareFields = new Set<string>(["sys.f.type", "sys.f.createdBy", ...LEDGER_FIELDS.share]);

/** Only Kitty's generated label, tag, creation stamp and share values are disposable. */
export function sharesWithNotes(
  expense: KittyExpense,
  rows: ReadonlyMap<NodeId, RawNodeLike>,
  names: ReadonlyMap<NodeId, string>,
  currency: string,
): Set<NodeId> {
  const notes = new Set<NodeId>();
  const weighted = isWeightedSplit(expense.shares);
  for (const share of expense.shares) {
    const row = rows.get(share.id)!;
    const label = formatShareText({
      memberName: names.get(share.memberId) ?? share.memberId,
      amount: share.amount, weight: share.weight ?? 1, currency, weighted,
    });
    if (
      row.children.length > 0 ||
      (row.text !== "" && row.text !== label) ||
      refListOf(row, "sys.f.type").some((tag) => tag !== KITTY_TAGS.share) ||
      Object.keys(row.props).some((field) => !shareFields.has(field))
    ) notes.add(row.id);
  }
  return notes;
}

export interface AddExpenseBatchArgs {
  readonly groupId: NodeId;
  readonly expenseId?: NodeId;
  readonly description: string;
  readonly date: string;
  readonly amount: number;
  readonly origAmount: number;
  readonly origCurrency: string;
  readonly baseCurrency: string;
  readonly fxRate: number;
  readonly fxDate: string;
  readonly fxSource: FxRateSource;
  readonly payerId: NodeId;
  readonly category: ExpenseCategory;
  readonly via: ExpenseVia;
  readonly kind: ExpenseKind;
  readonly createdById: NodeId | null;
  readonly receiptAsset: string | null;
  readonly members: readonly KittyMember[];
  readonly shares: readonly { readonly memberId: NodeId; readonly weight: number; readonly amount: number }[];
  readonly items?: readonly { readonly text: string; readonly amount: number; readonly memberIds?: readonly NodeId[] }[];
}

export function buildAddExpenseBatch(args: AddExpenseBatchArgs): {
  readonly expenseId: NodeId;
  readonly shareIds: readonly NodeId[];
  readonly itemIds: readonly NodeId[];
  readonly calls: readonly BatchCallItem[];
} {
  const F = KITTY_FIELDS;
  const expenseId = args.expenseId ?? makeKittyNodeId("exp");
  const props: { field: string; value: PropValue }[] = [
    { field: F.date, value: { t: "str", v: args.date } },
    { field: F.amount, value: { t: "num", v: args.amount } },
    { field: F.origAmount, value: { t: "num", v: args.origAmount } },
    { field: F.origCurrency, value: { t: "str", v: args.origCurrency.toUpperCase() } },
    { field: F.fxRate, value: { t: "num", v: args.fxRate } },
    { field: F.fxDate, value: { t: "str", v: args.fxDate } },
    { field: F.fxSource, value: { t: "str", v: args.fxSource } },
    { field: F.payer, value: { t: "ref", v: args.payerId } },
    { field: F.category, value: { t: "str", v: args.category } },
    { field: F.via, value: { t: "str", v: args.via } },
    { field: F.kind, value: { t: "str", v: args.kind } },
    { field: F.status, value: { t: "str", v: "confirmed" } },
    { field: F.voided, value: { t: "bool", v: false } },
  ];
  if (args.receiptAsset !== null && args.receiptAsset.length > 0) {
    props.push({ field: F.receipt, value: { t: "str", v: args.receiptAsset } });
  }
  if (args.createdById !== null) {
    props.push({ field: F.createdBy, value: { t: "ref", v: args.createdById } });
  }

  const calls: BatchCallItem[] = [
    {
      action: "node.add",
      input: {
        id: expenseId,
        text: args.description,
        parent: args.groupId,
        tags: [KITTY_TAGS.expense],
        props,
      },
    },
  ];

  const memberNameOf = (id: NodeId) => args.members.find((m) => m.id === id)?.name ?? id;
  const weighted = isWeightedSplit(args.shares);
  const shareIds: NodeId[] = [];
  for (const s of args.shares) {
    const shareId = makeKittyNodeId("shr");
    shareIds.push(shareId);
    calls.push({
      action: "node.add",
      input: {
        id: shareId,
        text: formatShareText({
          memberName: memberNameOf(s.memberId),
          amount: s.amount,
          currency: args.baseCurrency,
          weight: s.weight,
          weighted,
        }),
        parent: expenseId,
        tags: [KITTY_TAGS.share],
        props: [
          { field: F.expense, value: { t: "ref", v: expenseId } },
          { field: F.member, value: { t: "ref", v: s.memberId } },
          { field: F.weight, value: { t: "num", v: s.weight } },
          { field: F.shareAmount, value: { t: "num", v: s.amount } },
        ],
      },
    });
  }

  const itemIds: NodeId[] = [];
  for (const item of args.items ?? []) {
    const itemId = makeKittyNodeId("itm");
    itemIds.push(itemId);
    const itemProps: { field: string; value: PropValue }[] = [
      { field: F.itemAmount, value: { t: "num", v: item.amount } },
    ];
    for (const memberId of item.memberIds ?? []) {
      itemProps.push({ field: F.itemMembers, value: { t: "ref", v: memberId } });
    }
    calls.push({
      action: "node.add",
      input: {
        id: itemId,
        text: item.text,
        parent: expenseId,
        tags: [KITTY_TAGS.item],
        props: itemProps,
      },
    });
  }

  return { expenseId, shareIds, itemIds, calls };
}

interface ExpensePatch {
  description?: string;
  date?: string;
  amount?: number;
  origAmount?: number;
  origCurrency?: string;
  fxRate?: number;
  fxDate?: string;
  fxSource?: FxRateSource;
  payerId?: NodeId;
  category?: ExpenseCategory;
  voided?: boolean;
  shares?: readonly { readonly memberId: NodeId; readonly weight: number; readonly amount?: number }[];
}

/** When the payer is outside the split, the first member gets the remainder. */
function sameSplit(a: readonly KittyShare[], b: readonly { memberId: NodeId; weight: number }[]) {
  return a.length === b.length && a.every((row, i) =>
    row.memberId === b[i]?.memberId && (row.weight ?? 1) === b[i]?.weight);
}

/** Keep a newer split. Otherwise recover the original order and each member's
 * total (an old duplicate could contribute several rows). Before snapshots,
 * the only record was an ordered map of weights. */
function priorSplit(expense: KittyExpense, change: KittyEditChange) {
  if (change.nextShares && !sameSplit(expense.shares, change.nextShares)) return;
  const saved = Array.isArray(change.previousShares) ? change.previousShares : [];
  const weights = change.field === "shares" && change.old && typeof change.old === "object"
    ? change.old as Record<string, number>
    : Object.fromEntries(saved.map((s) => [s.memberId, s.weight ?? 1]));
  const amounts = new Map<NodeId, number>();
  if (saved.every((row) => Number.isInteger(row.amount))) {
    for (const { memberId, amount } of saved) {
      amounts.set(memberId, (amounts.get(memberId) ?? 0) + amount);
    }
  }
  const members = new Set([...amounts.keys(), ...Object.keys(weights)]);
  return [...members].map((memberId) => {
    const weight = Number(weights[memberId]);
    const amount = amounts.get(memberId);
    return { memberId, weight: weight > 0 ? weight : 1, ...(amount === undefined ? {} : { amount }) };
  });
}

/** Invert only changes that still stand. A subsequent edit to another
 * field is independent, and a replacement of this value wins. */
export function revertPatch(expense: KittyExpense, target: KittyEditRecord): ExpensePatch {
  const patch: ExpensePatch = {};

  const snapshot = target.changes.find((ch) => ch.previousShares || ch.field === "shares");
  const split = snapshot && priorSplit(expense, snapshot);
  if (split?.length) patch.shares = split;
  for (const ch of target.changes) {
    if (ch.field === "shares") continue;
    if (ch.new !== undefined && expense[ch.field as keyof KittyExpense] !== ch.new) continue;
    if (ch.field === "description" && typeof ch.old === "string") patch.description = ch.old;
    else if (ch.field === "date" && typeof ch.old === "string") patch.date = ch.old;
    else if (ch.field === "amount" && typeof ch.old === "number") patch.amount = ch.old;
    else if (ch.field === "origAmount" && typeof ch.old === "number") patch.origAmount = ch.old;
    else if (ch.field === "origCurrency" && typeof ch.old === "string") patch.origCurrency = ch.old;
    else if (ch.field === "fxRate" && typeof ch.old === "number") patch.fxRate = ch.old;
    else if (ch.field === "fxDate" && typeof ch.old === "string") patch.fxDate = ch.old;
    else if (
      ch.field === "fxSource" &&
      (ch.old === "frankfurter" ||
        ch.old === "group-last" ||
        ch.old === "manual" ||
        ch.old === "same-currency")
    ) {
      patch.fxSource = ch.old;
    }
    else if (ch.field === "payerId" && typeof ch.old === "string") patch.payerId = ch.old;
    else if (ch.field === "category" && typeof ch.old === "string") {
      patch.category = ch.old as ExpenseCategory;
    } else if (ch.field === "voided" && typeof ch.old === "boolean") patch.voided = ch.old;
  }
  return patch;
}

export interface EditExpenseBatchArgs {
  readonly expense: KittyExpense;
  readonly keepAsNotes: ReadonlySet<NodeId>;
  readonly patch: Readonly<ExpensePatch>;
  readonly kind: EditKind;
  readonly via: EditVia;
  readonly whoId: NodeId | null;
  readonly whoName: string;
  readonly when: string;
  readonly prompt: string | null;
  readonly revertsEditId?: NodeId | null;
  readonly members: readonly KittyMember[];
  readonly baseCurrency: string;
}

export function buildEditExpenseBatch(args: EditExpenseBatchArgs): {
  readonly editId: NodeId;
  readonly changes: readonly KittyEditChange[];
  readonly summary: string;
  readonly calls: readonly BatchCallItem[];
} | null {
  const F = KITTY_FIELDS;
  const e = args.expense;
  const p = args.patch;

  const changes: KittyEditChange[] = [];
  const setProps: { field: string; value: PropValue }[] = [];
  const unsetFields: string[] = [];

  const nextAmount = p.amount ?? e.amount;
  const nextPayerId = p.payerId ?? e.payerId;

  if (p.description !== undefined && p.description !== e.description) {
    changes.push({ field: "description", old: e.description, new: p.description });
  }
  if (p.date !== undefined && p.date !== e.date) {
    changes.push({ field: "date", old: e.date, new: p.date });
    unsetFields.push(F.date);
    setProps.push({ field: F.date, value: { t: "str", v: p.date } });
  }
  if (p.amount !== undefined && p.amount !== e.amount) {
    changes.push({ field: "amount", old: e.amount, new: p.amount });
    unsetFields.push(F.amount);
    setProps.push({ field: F.amount, value: { t: "num", v: p.amount } });
  }
  if (p.origAmount !== undefined && p.origAmount !== e.origAmount) {
    changes.push({ field: "origAmount", old: e.origAmount, new: p.origAmount });
    unsetFields.push(F.origAmount);
    setProps.push({ field: F.origAmount, value: { t: "num", v: p.origAmount } });
  }
  if (p.origCurrency !== undefined && p.origCurrency.toUpperCase() !== e.origCurrency.toUpperCase()) {
    const upper = p.origCurrency.toUpperCase();
    changes.push({ field: "origCurrency", old: e.origCurrency, new: upper });
    unsetFields.push(F.origCurrency);
    setProps.push({ field: F.origCurrency, value: { t: "str", v: upper } });
  }
  if (p.fxRate !== undefined && p.fxRate !== e.fxRate) {
    changes.push({ field: "fxRate", old: e.fxRate, new: p.fxRate });
    unsetFields.push(F.fxRate);
    setProps.push({ field: F.fxRate, value: { t: "num", v: p.fxRate } });
  }
  if (p.fxDate !== undefined && p.fxDate !== e.fxDate) {
    changes.push({ field: "fxDate", old: e.fxDate, new: p.fxDate });
    unsetFields.push(F.fxDate);
    setProps.push({ field: F.fxDate, value: { t: "str", v: p.fxDate } });
  }
  if (p.fxSource !== undefined && p.fxSource !== e.fxSource) {
    changes.push({ field: "fxSource", old: e.fxSource, new: p.fxSource });
    unsetFields.push(F.fxSource);
    setProps.push({ field: F.fxSource, value: { t: "str", v: p.fxSource } });
  }
  if (p.payerId !== undefined && p.payerId !== e.payerId) {
    changes.push({ field: "payerId", old: e.payerId, new: p.payerId });
    unsetFields.push(F.payer);
    setProps.push({ field: F.payer, value: { t: "ref", v: p.payerId } });
  }
  if (p.category !== undefined && p.category !== e.category) {
    changes.push({ field: "category", old: e.category, new: p.category });
    unsetFields.push(F.category);
    setProps.push({ field: F.category, value: { t: "str", v: p.category } });
  }
  if (p.voided !== undefined && p.voided !== e.voided) {
    changes.push({ field: "voided", old: e.voided, new: p.voided });
    unsetFields.push(F.voided);
    setProps.push({ field: F.voided, value: { t: "bool", v: p.voided } });
  }

  // Old rows can name another expense. Keep the first correctly linked row for each member.
  const existingByMember = new Map<NodeId, KittyShare>();
  for (const row of e.shares) {
    const previous = existingByMember.get(row.memberId);
    if (!previous || (previous.expenseId !== e.id && row.expenseId === e.id))
      existingByMember.set(row.memberId, row);
  }
  const current = e.shares.filter((row) => existingByMember.get(row.memberId) === row);
  const financialEdit = changes.findIndex((change) =>
    ["amount", "origAmount", "payerId", "origCurrency", "fxRate"].includes(change.field));
  let nextShares: readonly DraftShareSpec[] | undefined;
  if (p.shares || financialEdit >= 0) {
    const weights = p.shares ?? current.map((s) => ({ memberId: s.memberId, weight: s.weight ?? 1 }));
    // Saved cents only apply to their original total. A later amount edit
    // keeps its total, divided using the split selected above.
    nextShares = p.shares?.every((s): s is DraftShareSpec => s.amount !== undefined) &&
        p.shares.reduce((sum, row) => sum + row.amount, 0) === nextAmount
      ? p.shares
      : computeWeightedShares(nextAmount, weights, nextPayerId);
    // Keep one snapshot on the split change, or on the financial change that
    // caused the recalculation. The summary then lists only what was edited.
    const snapshot = { previousShares: e.shares, nextShares };
    if (!sameSplit(e.shares, nextShares) || current.some((s) => s.expenseId !== e.id) ||
        (financialEdit < 0 && nextShares.some((s) => existingByMember.get(s.memberId)?.amount !== s.amount))) {
      changes.push({
        field: "shares",
        old: Object.fromEntries(current.map((s) => [s.memberId, s.weight ?? 1])),
        new: Object.fromEntries(nextShares.map((s) => [s.memberId, s.weight])),
        ...snapshot,
      });
    } else if (financialEdit >= 0) {
      changes[financialEdit] = { ...changes[financialEdit]!, ...snapshot };
    } else {
      nextShares = undefined;
    }
  }

  if (changes.length === 0 && args.kind !== "revert") return null;

  const calls: BatchCallItem[] = [];

  if (p.description !== undefined || setProps.length > 0) {
    calls.push({
      action: "node.update",
      input: {
        id: e.id,
        ...(p.description !== undefined && p.description !== e.description
          ? { text: p.description }
          : {}),
        ...(unsetFields.length > 0 ? { unsetProps: unsetFields.map((field) => ({ field })) } : {}),
        ...(setProps.length > 0 ? { setProps } : {}),
      },
    });
  }

  if (nextShares) {
    const nextMembers = new Set(nextShares.map((s) => s.memberId));

    // Dropped and duplicate shares leave the split in the same audited batch.
    for (const oldShare of e.shares) {
      if (!nextMembers.has(oldShare.memberId) || existingByMember.get(oldShare.memberId) !== oldShare) {
        const id = oldShare.id;
        const keep = args.keepAsNotes.has(id);
        const unsetProps = [
          { field: "sys.f.type", value: { t: "ref", v: KITTY_TAGS.share } },
          ...(keep ? LEDGER_FIELDS.share.map((field) => ({ field })) : []),
        ];
        calls.push({ action: "node.update", input: { id, unsetProps } });
        if (!keep) calls.push({ action: "node.delete", input: { id } });
      }
    }

    // Update existing or add new shares
    const memberNameOf = (id: NodeId) => args.members.find((m) => m.id === id)?.name ?? id;
    const weighted = isWeightedSplit(nextShares);
    // A position counts every child, including personal notes. Leave the
    // surviving rows in place and append new ones unless the order changes.
    const remaining = current.filter((s) => nextMembers.has(s.memberId));
    const reordered = remaining.some((s, i) => s.memberId !== nextShares[i]?.memberId);
    for (const [position, nextShare] of nextShares.entries()) {
      const placement = reordered ? { position } : {};
      const shareText = formatShareText({
        memberName: memberNameOf(nextShare.memberId),
        amount: nextShare.amount,
        currency: args.baseCurrency,
        weight: nextShare.weight,
        weighted,
      });
      const existing = existingByMember.get(nextShare.memberId);
      if (existing !== undefined) {
        calls.push({
          action: "node.update",
          input: {
            id: existing.id,
            ...placement,
            text: shareText,
            unsetProps: [{ field: F.expense }, { field: F.weight }, { field: F.shareAmount }],
            setProps: [
              { field: F.expense, value: { t: "ref", v: e.id } },
              { field: F.weight, value: { t: "num", v: nextShare.weight } },
              { field: F.shareAmount, value: { t: "num", v: nextShare.amount } },
            ],
          },
        });
      } else {
        const shareId = makeKittyNodeId("shr");
        calls.push({
          action: "node.add",
          input: {
            id: shareId,
            ...placement,
            text: shareText,
            parent: e.id,
            tags: [KITTY_TAGS.share],
            props: [
              { field: F.expense, value: { t: "ref", v: e.id } },
              { field: F.member, value: { t: "ref", v: nextShare.memberId } },
              { field: F.weight, value: { t: "num", v: nextShare.weight } },
              { field: F.shareAmount, value: { t: "num", v: nextShare.amount } },
            ],
          },
        });
      }
    }
  }

  const editId = makeKittyNodeId("edt");
  const summary = formatChangeSummary(changes, args.members, args.baseCurrency) || "Kept later edits";
  const editProps: { field: string; value: PropValue }[] = [
    { field: F.expense, value: { t: "ref", v: e.id } },
    { field: F.editWhoName, value: { t: "str", v: args.whoName } },
    { field: F.editWhen, value: { t: "str", v: args.when } },
    { field: F.editVia, value: { t: "str", v: args.via } },
    { field: F.editChanges, value: { t: "str", v: JSON.stringify(changes) } },
    { field: F.editKind, value: { t: "str", v: args.kind } },
  ];
  if (args.whoId !== null) {
    editProps.push({ field: F.editWho, value: { t: "ref", v: args.whoId } });
  }
  if (args.prompt !== null && args.prompt.trim().length > 0) {
    editProps.push({ field: F.editPrompt, value: { t: "str", v: args.prompt.trim() } });
  }
  if (args.revertsEditId !== undefined && args.revertsEditId !== null) {
    editProps.push({ field: F.revertsEdit, value: { t: "ref", v: args.revertsEditId } });
  }

  calls.push({
    action: "node.add",
    input: {
      id: editId,
      text: summary,
      parent: e.id,
      tags: [KITTY_TAGS.edit],
      props: editProps,
    },
  });

  return { editId, changes, summary, calls };
}

export interface RawEditPatch {
  readonly description?: string;
  readonly date?: string;
  readonly amount?: number;
  readonly origAmount?: number;
  readonly origCurrency?: string;
  readonly fxRate?: number;
  readonly fxDate?: string;
  readonly fxSource?: FxRateSource;
  readonly payerId?: string;
  readonly category?: string;
  readonly shares?: readonly { readonly memberId: string; readonly weight?: number }[];
}

export type NormalizeEditPatchResult =
  | { readonly ok: true; readonly patch: EditExpenseBatchArgs["patch"] }
  | { readonly ok: false; readonly error: string };

/**
 * Validate and normalize an expense edit patch against its parent group and FX invariants:
 * - Rejects payer or share members that do not belong to the group.
 * - Rejects non-integer or non-positive amounts / invalid weights / invalid FX rates.
 * - Keeps amount, origAmount, origCurrency, fxRate, fxDate, and fxSource mutually consistent.
 */
export function normalizeEditPatch(args: {
  readonly expense: KittyExpense;
  readonly rawPatch: RawEditPatch;
  readonly members: readonly KittyMember[];
  readonly baseCurrency: string;
  readonly groupId: NodeId;
}): NormalizeEditPatchResult {
  const { expense, rawPatch, members, baseCurrency, groupId } = args;
  const memberIds = new Set(members.map((m) => m.id));

  if (rawPatch.payerId !== undefined && !memberIds.has(rawPatch.payerId)) {
    return { ok: false, error: `Payer ${rawPatch.payerId} is not a member of group ${groupId}` };
  }

  let normalizedShares: readonly { readonly memberId: NodeId; readonly weight: number }[] | undefined;
  if (rawPatch.shares !== undefined) {
    if (rawPatch.shares.length === 0) {
      return { ok: false, error: "At least one share is required" };
    }
    const built: { memberId: NodeId; weight: number }[] = [];
    for (const s of rawPatch.shares) {
      if (!memberIds.has(s.memberId)) {
        return { ok: false, error: `Share member ${s.memberId} is not in group ${groupId}` };
      }
      const weight = s.weight ?? 1;
      if (!Number.isFinite(weight) || weight <= 0) {
        return { ok: false, error: "Share weight must be a positive number" };
      }
      built.push({ memberId: s.memberId, weight });
    }
    normalizedShares = built;
  }

  if (rawPatch.amount !== undefined && (!Number.isInteger(rawPatch.amount) || rawPatch.amount <= 0)) {
    return { ok: false, error: "amount must be a positive integer in minor units" };
  }
  if (
    rawPatch.origAmount !== undefined &&
    (!Number.isInteger(rawPatch.origAmount) || rawPatch.origAmount <= 0)
  ) {
    return { ok: false, error: "origAmount must be a positive integer in minor units" };
  }
  if (rawPatch.fxRate !== undefined && (!Number.isFinite(rawPatch.fxRate) || rawPatch.fxRate <= 0)) {
    return { ok: false, error: "fxRate must be a positive number" };
  }

  const patch: ExpensePatch = {};

  if (rawPatch.description !== undefined) patch.description = rawPatch.description.trim();
  if (rawPatch.date !== undefined) patch.date = rawPatch.date;
  if (rawPatch.payerId !== undefined) patch.payerId = rawPatch.payerId;
  if (rawPatch.category !== undefined) patch.category = rawPatch.category as ExpenseCategory;
  if (normalizedShares !== undefined) patch.shares = normalizedShares;

  const base = baseCurrency.toUpperCase();
  const curOrigCurrency = expense.origCurrency.toUpperCase();
  const nextOrigCurrency = (rawPatch.origCurrency ?? curOrigCurrency).toUpperCase();
  const currencyChanged = rawPatch.origCurrency !== undefined && nextOrigCurrency !== curOrigCurrency;
  const nextDate = (rawPatch.date ?? expense.date).slice(0, 10);

  if (nextOrigCurrency === base) {
    if (rawPatch.fxRate !== undefined && rawPatch.fxRate !== 1) {
      return { ok: false, error: `fxRate must be 1 for same-currency (${base}) expenses` };
    }
    if (
      rawPatch.amount !== undefined &&
      rawPatch.origAmount !== undefined &&
      rawPatch.amount !== rawPatch.origAmount
    ) {
      return {
        ok: false,
        error: `amount (${rawPatch.amount}) and origAmount (${rawPatch.origAmount}) must match for same-currency (${base}) expenses`,
      };
    }

    const syncedAmount =
      rawPatch.amount ?? rawPatch.origAmount ?? (currencyChanged ? expense.amount : undefined);
    if (syncedAmount !== undefined) {
      patch.amount = syncedAmount;
      patch.origAmount = syncedAmount;
    }

    const needsSameCurrencyFxReset =
      currencyChanged ||
      rawPatch.fxRate !== undefined ||
      rawPatch.fxSource !== undefined ||
      expense.fxRate !== 1 ||
      expense.fxSource !== "same-currency";

    if (needsSameCurrencyFxReset) {
      patch.origCurrency = base;
      patch.fxRate = 1;
      patch.fxDate = rawPatch.fxDate ?? nextDate;
      patch.fxSource = "same-currency";
    } else if (rawPatch.fxDate !== undefined) {
      patch.fxDate = rawPatch.fxDate;
    }
  } else {
    // Foreign-currency expense
    if (currencyChanged && rawPatch.fxRate === undefined) {
      return {
        ok: false,
        error: `Changing origCurrency to ${nextOrigCurrency} requires an explicit fxRate`,
      };
    }

    const hasAmt = rawPatch.amount !== undefined;
    const hasOrig = rawPatch.origAmount !== undefined;
    const hasFx = rawPatch.fxRate !== undefined;

    if (hasAmt && !hasOrig && !hasFx && !currencyChanged) {
      // Base amount changed on a foreign-currency expense: keep origAmount and update effective fxRate
      const origMajor = fromMinorUnits(expense.origAmount, nextOrigCurrency);
      const baseMajor = fromMinorUnits(rawPatch.amount!, base);
      const derivedRate =
        origMajor > 0 ? Math.round((baseMajor / origMajor) * 1_000_000) / 1_000_000 : expense.fxRate;
      patch.amount = rawPatch.amount;
      patch.fxRate = derivedRate > 0 ? derivedRate : expense.fxRate;
      patch.fxDate = rawPatch.fxDate ?? nextDate;
      patch.fxSource = rawPatch.fxSource ?? "manual";
    } else if ((hasOrig || hasFx || currencyChanged) && !hasAmt) {
      const nextOrig = rawPatch.origAmount ?? expense.origAmount;
      const nextRate = rawPatch.fxRate ?? expense.fxRate;
      const computedAmount = convertMinorUnits(nextOrig, nextOrigCurrency, base, nextRate);
      if (!Number.isInteger(computedAmount) || computedAmount <= 0) {
        return { ok: false, error: "Converted base amount must be a positive integer in minor units" };
      }
      patch.amount = computedAmount;
      if (hasOrig) patch.origAmount = nextOrig;
      if (currencyChanged) patch.origCurrency = nextOrigCurrency;
      if (hasFx) patch.fxRate = nextRate;
      if (hasFx || currencyChanged) {
        patch.fxDate = rawPatch.fxDate ?? nextDate;
        patch.fxSource = rawPatch.fxSource ?? "manual";
      } else {
        if (rawPatch.fxDate !== undefined) patch.fxDate = rawPatch.fxDate;
        if (rawPatch.fxSource !== undefined) patch.fxSource = rawPatch.fxSource;
      }
    } else if (hasAmt && (hasOrig || hasFx || currencyChanged)) {
      const nextOrig = rawPatch.origAmount ?? expense.origAmount;
      if (hasFx) {
        const expected = convertMinorUnits(nextOrig, nextOrigCurrency, base, rawPatch.fxRate!);
        if (Math.abs(rawPatch.amount! - expected) > 1) {
          return {
            ok: false,
            error: `amount (${rawPatch.amount}) does not match origAmount * fxRate (${expected})`,
          };
        }
        patch.fxRate = rawPatch.fxRate;
      } else {
        const origMajor = fromMinorUnits(nextOrig, nextOrigCurrency);
        const baseMajor = fromMinorUnits(rawPatch.amount!, base);
        const derivedRate =
          origMajor > 0 ? Math.round((baseMajor / origMajor) * 1_000_000) / 1_000_000 : expense.fxRate;
        patch.fxRate = derivedRate > 0 ? derivedRate : expense.fxRate;
      }
      patch.amount = rawPatch.amount;
      if (hasOrig) patch.origAmount = nextOrig;
      if (currencyChanged) patch.origCurrency = nextOrigCurrency;
      patch.fxDate = rawPatch.fxDate ?? nextDate;
      patch.fxSource = rawPatch.fxSource ?? "manual";
    } else {
      if (rawPatch.fxDate !== undefined) patch.fxDate = rawPatch.fxDate;
      if (rawPatch.fxSource !== undefined) patch.fxSource = rawPatch.fxSource;
    }
  }

  return { ok: true, patch };
}
