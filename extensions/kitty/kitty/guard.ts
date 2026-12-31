import type { CommitCall, NodeId, NodeLike, PropValue } from "kb-ext-sdk";
import { NO_IDENTITY_MESSAGE, displayPersonId, isKnownPerson } from "./identity.ts";
import {
  expenseRows,
  expenseStatusOf,
  nodeHasTag as hasTag,
  numPropOf as numProp,
  refPropOf as refProp,
  strPropOf as strProp,
} from "./ledger.ts";
import { KITTY_FIELDS, KITTY_TAGS } from "./model.ts";

const VALID_EDIT_KINDS = new Set(["edit", "revert", "void", "restore"]);
const VALID_EDIT_VIAS = new Set(["agent", "person", "settle-up"]);

export const KITTY_REFUSAL_PREFIX = "Kept by Kitty — change it in Kitty.";

function refuse(clause: string): string {
  return `${KITTY_REFUSAL_PREFIX} ${clause}`;
}

/** Fields on #kitty-expense whose modification on a confirmed expense requires a #kitty-edit. */
const GUARDED_EXPENSE_FIELDS: readonly NodeId[] = [
  KITTY_FIELDS.date,
  KITTY_FIELDS.amount,
  KITTY_FIELDS.origAmount,
  KITTY_FIELDS.origCurrency,
  KITTY_FIELDS.fxRate,
  KITTY_FIELDS.fxDate,
  KITTY_FIELDS.fxSource,
  KITTY_FIELDS.payer,
  KITTY_FIELDS.category,
  KITTY_FIELDS.via,
  KITTY_FIELDS.kind,
  KITTY_FIELDS.status,
  KITTY_FIELDS.voided,
  KITTY_FIELDS.receipt,
];

/** Fields on #kitty-share whose modification requires a #kitty-edit on a confirmed parent expense. */
const GUARDED_SHARE_FIELDS: readonly NodeId[] = [
  KITTY_FIELDS.expense,
  KITTY_FIELDS.member,
  KITTY_FIELDS.weight,
  KITTY_FIELDS.exactAmount,
  KITTY_FIELDS.shareAmount,
];

const confirmed = (node: NodeLike | undefined) =>
  node !== undefined && hasTag(node, KITTY_TAGS.expense) && expenseStatusOf(node) === "confirmed";

const changed = (before: NodeLike | undefined, after: NodeLike, field: NodeId): boolean =>
  JSON.stringify(before?.props[field] ?? []) !== JSON.stringify(after.props[field] ?? []);

/** Put-back node id -> serialized `kitty.f.personId` from top-level or batched `node.putBack`. */
function putBackPersonIds(call: CommitCall): ReadonlyMap<NodeId, string> {
  const out = new Map<NodeId, string>();
  type Call = { readonly action?: string; readonly input?: { readonly nodes?: unknown; readonly calls?: unknown } | null };
  const top = { action: call.action.id, input: call.invocation.input } as Call;
  const batched = top.action === "node.batch" ? top.input?.calls : undefined;
  for (const c of [top, ...(Array.isArray(batched) ? (batched as readonly (Call | null)[]) : [])]) {
    if (c?.action !== "node.putBack" || !Array.isArray(c.input?.nodes)) continue;
    for (const n of c.input.nodes as readonly { id?: unknown; props?: Record<NodeId, PropValue[]> }[]) {
      if (typeof n?.id === "string") out.set(n.id, JSON.stringify(n.props?.[KITTY_FIELDS.personId] ?? []));
    }
  }
  return out;
}

function propsDiffer(
  before: NodeLike,
  after: NodeLike,
  fields: readonly NodeId[],
  checkText: boolean,
): boolean {
  if (checkText && before.text !== after.text) return true;
  return fields.some((field) => changed(before, after, field));
}

/**
 * Pure commit guard for Kitty ledger integrity.
 * Returns null if the commit is allowed, or a refusal message explaining which rule failed.
 *
 * Enforced invariants:
 * 1. Amounts (expense amount, original amount, share amount, item amount) must be valid
 *    non-negative integer minor units (and expense amounts strictly positive > 0).
 * 2. #kitty-edit records are immutable: existing edit records may not be modified or deleted.
 * 3. Confirmed #kitty-expense nodes cannot be deleted (void them instead) or moved/reparented
 *    out of their #kitty-group (which would drop them from group balances).
 * 4. Any modification to a confirmed #kitty-expense or any of its #kitty-share children
 *    (including raw `kb set`) MUST include a newly created #kitty-edit child in the same transaction.
 * 5. Every confirmed #kitty-expense touched in the commit (or whose shares are touched)
 *    must have at least one #kitty-share child, and its shares must sum EXACTLY to its amount.
 * 6. A `kitty.f.personId` link on any node is added, changed, or cleared only by the
 *    acting human it names (one non-empty string). Deletions and `store.restore` are exempt;
 *    `node.putBack` (alone or in `node.batch`, absent before) is exempt only for `human` (kb trusts the snapshot).
 */
export function kittyCommitRefusal(call: CommitCall): string | null {
  const writtenById = new Map<NodeId, NodeLike | undefined>();
  for (const w of call.writes) {
    const id = w.after?.id ?? w.before?.id;
    if (id !== undefined) writtenById.set(id, w.after);
  }

  const afterOf = (id: NodeId): NodeLike | undefined => {
    if (writtenById.has(id)) return writtenById.get(id);
    return call.nodeOf(id);
  };

  // Track new #kitty-edit records created in this commit, indexed by parent expense id
  const newEditsByExpense = new Map<NodeId, NodeLike[]>();
  const expensesNeedingEdit = new Set<NodeId>();
  const expenses = new Set<NodeId>();
  const isStoreRestore = call.action.id === "store.restore";
  const restoredPersonIds = isStoreRestore || call.invocation.actor !== "human" ? null : putBackPersonIds(call);

  // Pass 1: validate individual written nodes, immutability, negative amounts, and collect expenses
  for (const { before, after } of call.writes) {
    if (!isStoreRestore && after !== undefined && changed(before, after, KITTY_FIELDS.personId)) {
      const rawAfter = after.props[KITTY_FIELDS.personId] ?? [];
      if (!(before === undefined && restoredPersonIds?.get(after.id) === JSON.stringify(rawAfter))) {
        if (call.invocation.actor !== "human") return refuse("Only a person can claim or unlink a Kitty member.");
        const person = call.invocation.person;
        if (!isKnownPerson(person)) return refuse(NO_IDENTITY_MESSAGE);
        if (rawAfter.length > 1 || (rawAfter.length === 1 && (rawAfter[0]?.t !== "str" || !rawAfter[0].v.trim()))) {
          return refuse("A member's person link must be a single non-empty person id.");
        }
        const rawBefore = before?.props[KITTY_FIELDS.personId] ?? [];
        const badBefore = rawBefore.find((v) => v.t !== "str" || v.v !== person.id);
        if (badBefore !== undefined) {
          if (rawAfter.length === 0) return refuse("You can only unlink your own member.");
          const beforePid = strProp(before, KITTY_FIELDS.personId);
          return refuse(
            beforePid !== undefined
              ? `${after.text.trim() || after.id} is already claimed by ${displayPersonId(beforePid)}.`
              : "You can only change your own member link.",
          );
        }
        if (rawAfter.some((v) => v.t !== "str" || v.v !== person.id)) {
          return refuse("You can only claim a member for yourself.");
        }
      }
    }
    if (after) {
      const kinds = Object.values(KITTY_TAGS).filter((tag) => hasTag(after, tag));
      if (kinds.length > 1 && kinds.some((tag) => !hasTag(before, tag)))
        return refuse(`Row ${after.id} cannot have two Kitty tags.`);
    }
    // 0. Prevent moving/reparenting a confirmed #kitty-expense out of its #kitty-group
    if (before !== undefined && hasTag(before, KITTY_TAGS.group)) {
      const afterChildren = new Set(after?.children ?? []);
      for (const childId of before.children) {
        if (afterChildren.has(childId)) continue;
        const childBefore = call.nodeOf(childId);
        if (confirmed(childBefore)) {
          const childAfter = afterOf(childId);
          // Deletions of confirmed expenses are handled below with a dedicated message;
          // if the expense still exists, it is being moved/reparented out of its group.
          if (childAfter !== undefined) {
            const groupLabel = before.text.trim() || before.id;
            return refuse(`Moving an expense would take it out of ${groupLabel}.`);
          }
        }
      }
    }

    // Personal children change kb's bookkeeping, not the audit record.
    if (before && hasTag(before, KITTY_TAGS.edit)) {
      const fields = [...Object.keys(before.props), ...Object.keys(after?.props ?? {})]
        .filter((field) => field !== "sys.f.changedByOthers");
      if (!after || propsDiffer(before, after, fields, true))
        return refuse(`Edit record ${before.id} is immutable and cannot be modified or deleted.`);
    }

    // Collect newly created #kitty-edit records
    if (before === undefined && after !== undefined && hasTag(after, KITTY_TAGS.edit)) {
      const parentExpenseId = refProp(after, KITTY_FIELDS.expense);
      const kind = strProp(after, KITTY_FIELDS.editKind);
      const via = strProp(after, KITTY_FIELDS.editVia);
      const when = strProp(after, KITTY_FIELDS.editWhen);
      const changes = strProp(after, KITTY_FIELDS.editChanges);

      if (parentExpenseId === undefined) {
        return refuse(`Edit record ${after.id} must reference its parent expense (${KITTY_FIELDS.expense}).`);
      }
      if (kind === undefined || !VALID_EDIT_KINDS.has(kind)) {
        return refuse(`Edit record ${after.id} has invalid edit kind "${kind ?? ""}".`);
      }
      if (via === undefined || !VALID_EDIT_VIAS.has(via)) {
        return refuse(`Edit record ${after.id} has invalid edit via "${via ?? ""}".`);
      }
      if (when === undefined || when.trim().length === 0) {
        return refuse(`Edit record ${after.id} must record a timestamp (${KITTY_FIELDS.editWhen}).`);
      }
      if (changes === undefined || changes.trim().length === 0) {
        return refuse(`Edit record ${after.id} must record per-field changes (${KITTY_FIELDS.editChanges}).`);
      }
      const list = newEditsByExpense.get(parentExpenseId) ?? [];
      list.push(after);
      newEditsByExpense.set(parentExpenseId, list);
      continue;
    }

    // 2. Validate #kitty-item amounts
    if (after && hasTag(after, KITTY_TAGS.item) && (!hasTag(before, KITTY_TAGS.item) || changed(before, after, KITTY_FIELDS.itemAmount))) {
      const itemAmt = numProp(after, KITTY_FIELDS.itemAmount);
      if (itemAmt !== undefined && (!Number.isInteger(itemAmt) || itemAmt < 0)) {
        return refuse(`Receipt item ${after.id} amount must be a non-negative integer in minor units.`);
      }
    }

    // 3. Validate #kitty-expense writes
    const wasExpense = hasTag(before, KITTY_TAGS.expense);
    const isExpense = hasTag(after, KITTY_TAGS.expense);

    if (wasExpense && before !== undefined) {
      const wasConfirmed = confirmed(before);
      if (after === undefined) {
        if (wasConfirmed) {
          return refuse(`Confirmed expense ${before.id} cannot be deleted; void it instead.`);
        }
        continue;
      }
      if (wasConfirmed && !isExpense) {
        return refuse(`Confirmed expense ${before.id} cannot have its #kitty-expense tag removed.`);
      }
      if (wasConfirmed && propsDiffer(before, after, GUARDED_EXPENSE_FIELDS, true)) {
        expensesNeedingEdit.add(after.id);
      }
    }

    if (isExpense && after !== undefined) {
      const amount = numProp(after, KITTY_FIELDS.amount);
      if ((!wasExpense || changed(before, after, KITTY_FIELDS.amount)) &&
          (amount === undefined || !Number.isInteger(amount) || amount <= 0)) {
        return refuse(`Expense ${after.id} amount must be a positive integer in minor units.`);
      }
      const origAmount = numProp(after, KITTY_FIELDS.origAmount);
      if ((!wasExpense || changed(before, after, KITTY_FIELDS.origAmount)) &&
          origAmount !== undefined && (!Number.isInteger(origAmount) || origAmount <= 0)) {
        return refuse(`Expense ${after.id} original amount must be a positive integer in minor units.`);
      }
      const fxRate = numProp(after, KITTY_FIELDS.fxRate);
      if ((!wasExpense || changed(before, after, KITTY_FIELDS.fxRate)) &&
          fxRate !== undefined && (!Number.isFinite(fxRate) || fxRate <= 0)) {
        return refuse(`Expense ${after.id} FX rate must be a positive number.`);
      }
      expenses.add(after.id);
    }

    // 4. Validate #kitty-share writes
    const wasShare = hasTag(before, KITTY_TAGS.share);
    const isShare = hasTag(after, KITTY_TAGS.share);

    if (isShare && after !== undefined) {
      const shareAmt = numProp(after, KITTY_FIELDS.shareAmount);
      if ((!wasShare || changed(before, after, KITTY_FIELDS.shareAmount)) &&
          (shareAmt === undefined || !Number.isInteger(shareAmt) || shareAmt < 0)) {
        return refuse(`Share ${after.id} amount must be a non-negative integer in minor units.`);
      }
      const weight = numProp(after, KITTY_FIELDS.weight);
      if ((!wasShare || changed(before, after, KITTY_FIELDS.weight)) &&
          weight !== undefined && (!Number.isFinite(weight) || weight <= 0)) {
        return refuse(`Share ${after.id} weight must be positive.`);
      }
      const exact = numProp(after, KITTY_FIELDS.exactAmount);
      if ((!wasShare || changed(before, after, KITTY_FIELDS.exactAmount)) &&
          exact !== undefined && (!Number.isInteger(exact) || exact < 0)) {
        return refuse(`Share ${after.id} exact amount must be a non-negative integer.`);
      }
      const member = refProp(after, KITTY_FIELDS.member);
      if ((!wasShare || changed(before, after, KITTY_FIELDS.member)) && member === undefined) {
        return refuse(`Share ${after.id} must reference a #kitty-member.`);
      }
      const parentId = refProp(after, KITTY_FIELDS.expense);
      if (!wasShare || changed(before, after, KITTY_FIELDS.expense)) {
        const parent = parentId && afterOf(parentId);
        if (!parent || !hasTag(parent, KITTY_TAGS.expense) || !parent.children.includes(after.id))
          return refuse(`Share ${after.id} must be under the expense it names (${KITTY_FIELDS.expense}).`);
      }
      if (parentId) expenses.add(parentId);
    }
    if (wasShare && before) {
      const old = refProp(before, KITTY_FIELDS.expense);
      if (old !== undefined) {
        expenses.add(old);
        if (!after || !isShare || propsDiffer(before, after, GUARDED_SHARE_FIELDS, true))
          expensesNeedingEdit.add(old);
      }
    }
  }

  // A zero share changes who pays on the next edit even when today's sum is unchanged.
  for (const id of expenses) {
    const before = call.nodeOf(id);
    const after = afterOf(id);
    if (!after || !hasTag(after, KITTY_TAGS.expense)) continue;
    const previous = before && confirmed(before) ? expenseRows(before, call.nodeOf) : undefined;
    const { shares } = expenseRows(after, afterOf);
    const splitChanged = !previous || JSON.stringify(previous.shares) !== JSON.stringify(shares);
    if (previous) {
      const children = new Set(after.children);
      for (const share of previous.shares) {
        if (!children.has(share.id) && afterOf(share.id) && !afterOf("sys.trash")?.children.includes(share.id))
          return refuse("Moving a share would detach it from its expense.");
      }
      if (previous.edits.some((edit) => !children.has(edit.id)))
        return refuse(`Edit record on ${id} is immutable and cannot be detached.`);
      if (splitChanged || expensesNeedingEdit.has(id)) {
        const attached = newEditsByExpense.get(id)?.some((edit) => children.has(edit.id));
        if (!attached) return refuse(`Confirmed expense ${id} cannot be changed without a #kitty-edit record in the same transaction.`);
      }
    }
    if (!confirmed(after) || (!splitChanged && before && !propsDiffer(before, after, [KITTY_FIELDS.amount, KITTY_FIELDS.kind], false))) continue;

    const amount = numProp(after, KITTY_FIELDS.amount);
    if (amount === undefined || !Number.isInteger(amount) || amount <= 0)
      return refuse(`Confirmed expense ${id} must have a positive integer amount.`);
    if (shares.length === 0)
      return refuse(`Confirmed expense ${id} must have at least one #kitty-share child.`);
    let sum = 0;
    for (const share of shares) {
      if (!Number.isInteger(share.amount) || share.amount < 0)
        return refuse(`Share ${share.id} on expense ${id} has an invalid amount.`);
      sum += share.amount;
    }
    if (sum !== amount) return refuse(`Shares on expense ${id} sum to ${sum}, expected ${amount}.`);
    if (strProp(after, KITTY_FIELDS.kind) === "transfer" && shares.length !== 1)
      return refuse(`Settle-up transfer ${id} must have exactly one share (got ${shares.length}).`);
  }

  return null;
}
