import type { KbNode, NodeId, ValidationWrite } from "kb-ext-sdk";
import {
  expenseRows,
  expenseStatusOf,
  nodeHasTag as hasTag,
  numPropOf as numProp,
  refPropOf as refProp,
  strPropOf as strProp,
} from "./ledger.ts";
import { KITTY_FIELDS as F, KITTY_TAGS as T, LEDGER_FIELDS } from "./model.ts";

const auditedExpenseFields = LEDGER_FIELDS.expense.filter((field) => field !== F.via && field !== F.receipt);
const VALID_EDIT_KINDS = new Set(["edit", "revert", "void", "restore"]);
const VALID_EDIT_VIAS = new Set(["agent", "person", "settle-up"]);

export const KITTY_REFUSAL_PREFIX = "Kept by Kitty — change it in Kitty.";

function refuse(clause: string): string {
  return `${KITTY_REFUSAL_PREFIX} ${clause}`;
}

const confirmed = (row: KbNode | undefined) =>
  row !== undefined && hasTag(row, T.expense) && expenseStatusOf(row) === "confirmed";

function changed(before: KbNode | undefined, after: KbNode, field: NodeId) {
  return JSON.stringify(before?.props[field] ?? []) !== JSON.stringify(after.props[field] ?? []);
}

function edited(before: KbNode, after: KbNode, fields: readonly NodeId[]) {
  return before.text !== after.text || fields.some((field) => changed(before, after, field));
}

/** Check the part of a ledger entry being changed. An old error must not
 * prevent adding a personal note or repairing a different field. */
export function kittyRefusal({ before: { get }, after: afterOf, writes }: ValidationWrite): string | null {
  const audits = new Map<NodeId, NodeId>();
  const needsAudit = new Set<NodeId>();
  const expenses = new Set<NodeId>();

  for (const { before, after } of writes) {
    if (after) {
      const kinds = Object.values(T).filter((tag) => hasTag(after, tag));
      if (kinds.length > 1 && kinds.some((tag) => !hasTag(before, tag)))
        return refuse(`Row ${after.id} cannot have two Kitty tags.`);
    }
    if (before && hasTag(before, T.edit)) {
      // Adding a child changes kb's bookkeeping, not the audit record.
      if (!after || !hasTag(after, T.edit) || edited(before, after, LEDGER_FIELDS.edit))
        return refuse(`Edit record ${before.id} is immutable and cannot be modified or deleted.`);
    }
    if (after && hasTag(after, T.edit) && !hasTag(before, T.edit)) {
      const parentExpenseId = refProp(after, F.expense);
      const kind = strProp(after, F.editKind);
      const via = strProp(after, F.editVia);
      const when = strProp(after, F.editWhen);
      const changes = strProp(after, F.editChanges);

      if (parentExpenseId === undefined) {
        return refuse(`Edit record ${after.id} must reference its parent expense (${F.expense}).`);
      }
      if (kind === undefined || !VALID_EDIT_KINDS.has(kind)) {
        return refuse(`Edit record ${after.id} has invalid edit kind "${kind ?? ""}".`);
      }
      if (via === undefined || !VALID_EDIT_VIAS.has(via)) {
        return refuse(`Edit record ${after.id} has invalid edit via "${via ?? ""}".`);
      }
      if (when === undefined || when.trim().length === 0) {
        return refuse(`Edit record ${after.id} must record a timestamp (${F.editWhen}).`);
      }
      if (changes === undefined || changes.trim().length === 0) {
        return refuse(`Edit record ${after.id} must record per-field changes (${F.editChanges}).`);
      }
      if (!before) audits.set(after.id, parentExpenseId);
    }

    if (before && hasTag(before, T.group)) {
      const kept = new Set(after?.children);
      for (const id of before.children)
        if (!kept.has(id) && confirmed(get(id)) && afterOf(id))
          return refuse(`Moving an expense would take it out of ${before.text.trim() || before.id}.`);
    }

    if (before && hasTag(before, T.expense)) {
      const wasConfirmed = confirmed(before);
      if (wasConfirmed && !after) return refuse(`Confirmed expense ${before.id} cannot be deleted; void it instead.`);
      if (wasConfirmed && !hasTag(after, T.expense))
        return refuse(`Confirmed expense ${before.id} cannot have its #kitty-expense tag removed.`);
      if (wasConfirmed && after && edited(before, after, auditedExpenseFields)) needsAudit.add(before.id);
    }

    if (after && hasTag(after, T.item) && (!hasTag(before, T.item) || changed(before, after, F.itemAmount))) {
      const amount = numProp(after, F.itemAmount);
      if (amount !== undefined && (!Number.isInteger(amount) || amount < 0))
        return refuse(`Receipt item ${after.id} amount must be a non-negative integer in minor units.`);
    }

    if (after && hasTag(after, T.expense)) {
      const fresh = !hasTag(before, T.expense);
      const amount = numProp(after, F.amount);
      if ((fresh || changed(before, after, F.amount)) && (amount === undefined || !Number.isInteger(amount) || amount <= 0))
        return refuse(`Expense ${after.id} amount must be a positive integer in minor units.`);
      const original = numProp(after, F.origAmount);
      if ((fresh || changed(before, after, F.origAmount)) && original !== undefined && (!Number.isInteger(original) || original <= 0))
        return refuse(`Expense ${after.id} original amount must be a positive integer in minor units.`);
      const fx = numProp(after, F.fxRate);
      if ((fresh || changed(before, after, F.fxRate)) && fx !== undefined && (!Number.isFinite(fx) || fx <= 0))
        return refuse(`Expense ${after.id} FX rate must be a positive number.`);
      expenses.add(after.id);
    }

    const wasShare = hasTag(before, T.share);
    const isShare = hasTag(after, T.share);
    if (after && isShare) {
      const amount = numProp(after, F.shareAmount);
      if ((!wasShare || changed(before, after, F.shareAmount)) && (amount === undefined || !Number.isInteger(amount) || amount < 0))
        return refuse(`Share ${after.id} amount must be a non-negative integer in minor units.`);
      const weight = numProp(after, F.weight);
      if ((!wasShare || changed(before, after, F.weight)) && weight !== undefined && (!Number.isFinite(weight) || weight <= 0))
        return refuse(`Share ${after.id} weight must be positive.`);
      const exact = numProp(after, F.exactAmount);
      if ((!wasShare || changed(before, after, F.exactAmount)) && exact !== undefined && (!Number.isInteger(exact) || exact < 0))
        return refuse(`Share ${after.id} exact amount must be a non-negative integer.`);
      if ((!wasShare || changed(before, after, F.member)) && refProp(after, F.member) === undefined)
        return refuse(`Share ${after.id} must reference a #kitty-member.`);
      const parentId = refProp(after, F.expense);
      if (!wasShare || changed(before, after, F.expense)) {
        const parent = parentId && afterOf(parentId);
        if (!parent || !hasTag(parent, T.expense) || !parent.children.includes(after.id))
          return refuse(`Share ${after.id} must be under the expense it names (${F.expense}).`);
      }
      if (parentId) expenses.add(parentId);
    }
    if (before && wasShare && (!after || !isShare || edited(before, after, LEDGER_FIELDS.share))) {
      // Older shares can name a different expense. Only the containing
      // expense can gain the edit record that accounts for this change.
      const id = refProp(before, F.expense);
      const named = id ? get(id) : undefined;
      if (id) expenses.add(id);
      const contains = (row: KbNode | undefined) =>
        row && hasTag(row, T.expense) && row.children.includes(before.id);
      const owner = contains(named) ? named : writes.find((row) => contains(row.before))?.before;
      if (!owner) return refuse(`Share ${before.id} has a broken expense link. Edit the split in Kitty to repair it.`);
      expenses.add(owner.id);
      needsAudit.add(owner.id);
    }
  }

  // A zero share changes who pays on the next edit even when today's sum is unchanged.
  for (const id of expenses) {
    const before = get(id);
    const after = afterOf(id);
    if (!after) continue;
    const previous = before && hasTag(before, T.expense) ? expenseRows(before, get) : undefined;
    const { shares } = expenseRows(after, afterOf);
    const splitChanged = !previous || JSON.stringify(previous.shares) !== JSON.stringify(shares);
    if (previous) {
      const kept = new Set(after.children);
      if (previous.edits.some((edit) => !kept.has(edit.id)))
        return refuse(`Edit record on ${id} is immutable and cannot be detached.`);
      if (confirmed(before)) {
        for (const share of previous.shares)
          if (!kept.has(share.id) && afterOf(share.id) && !afterOf("sys.trash")?.children.includes(share.id))
            return refuse("Moving a share would detach it from its expense.");
        if ((splitChanged || needsAudit.has(id)) && !after.children.some((child) => audits.get(child) === id))
          return refuse(`Confirmed expense ${id} cannot be changed without a #kitty-edit record in the same transaction.`);
      }
    }
    if (!confirmed(after) || (confirmed(before) && !splitChanged && !changed(before, after, F.amount) && !changed(before, after, F.kind))) continue;

    const amount = numProp(after, F.amount);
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
    if (strProp(after, F.kind) === "transfer" && shares.length !== 1)
      return refuse(`Settle-up transfer ${id} must have exactly one share (got ${shares.length}).`);
  }

  return null;
}
