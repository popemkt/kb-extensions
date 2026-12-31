import type { KbNode, NodeId, ValidationWrite } from "kb-ext-sdk";
import {
  expenseStatusOf,
  nodeHasTag as hasTag,
  numPropOf as numProp,
  refPropOf as refProp,
  strPropOf as strProp,
} from "./ledger.ts";
import { KITTY_FIELDS as F, KITTY_TAGS as T, LEDGER_FIELDS } from "./model.ts";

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
  const totals = new Set<NodeId>();

  for (const { before, after } of writes) {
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
      if (wasConfirmed && after && edited(before, after, LEDGER_FIELDS.expense)) needsAudit.add(before.id);
      const kept = new Set(after?.children);
      for (const id of before.children) {
        if (kept.has(id)) continue;
        const child = get(id);
        if (hasTag(child, T.edit)) return refuse(`Edit record ${id} is immutable and cannot be detached.`);
        if (!wasConfirmed || !hasTag(child, T.share)) continue;
        // With Trash on, deletion leaves the removed share directly under Trash.
        if (afterOf(id) && !afterOf("sys.trash")?.children.includes(id))
          return refuse("Moving a share would detach it from its expense.");
        needsAudit.add(before.id);
        totals.add(before.id);
      }
      if (wasConfirmed && after) {
        const old = new Set(before.children);
        for (const id of after.children)
          if (!old.has(id) && hasTag(afterOf(id), T.share)) {
            needsAudit.add(before.id);
            totals.add(before.id);
          }
      }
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
      if (confirmed(after) && (!confirmed(before) || changed(before, after, F.amount) || changed(before, after, F.kind)))
        totals.add(after.id);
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
      if ((!wasShare || changed(before, after, F.expense)) && refProp(after, F.expense) === undefined)
        return refuse(`Share ${after.id} must reference its parent expense (${F.expense}).`);
    }
    if (wasShare || isShare) {
      if (before && after && wasShare === isShare && !edited(before, after, LEDGER_FIELDS.share)) continue;
      const old = wasShare ? refProp(before, F.expense) : undefined;
      const next = isShare ? refProp(after, F.expense) : undefined;
      for (const id of [old, next]) {
        if (!id) continue;
        if (confirmed(get(id))) needsAudit.add(id);
        if (!after || old !== next || changed(before, after, F.shareAmount)) totals.add(id);
      }
    }
  }

  for (const id of needsAudit) {
    if (!afterOf(id)?.children.some((child) => audits.get(child) === id))
      return refuse(`Confirmed expense ${id} cannot be changed without a #kitty-edit record in the same transaction.`);
  }

  // A changed split must still account for the whole expense.
  for (const expenseId of totals) {
    const afterExp = afterOf(expenseId);
    if (!afterExp || !confirmed(afterExp)) continue;

    const expenseAmount = numProp(afterExp, F.amount);
    if (expenseAmount === undefined || !Number.isInteger(expenseAmount) || expenseAmount <= 0) {
      return refuse(`Confirmed expense ${expenseId} must have a positive integer amount.`);
    }

    const shareNodes: KbNode[] = [];
    for (const childId of afterExp.children) {
      const child = afterOf(childId);
      if (child !== undefined && hasTag(child, T.share)) {
        shareNodes.push(child);
      }
    }

    if (shareNodes.length === 0) {
      return refuse(`Confirmed expense ${expenseId} must have at least one #kitty-share child.`);
    }

    let shareSum = 0;
    for (const share of shareNodes) {
      const amt = numProp(share, F.shareAmount);
      if (amt === undefined || !Number.isInteger(amt) || amt < 0) {
        return refuse(`Share ${share.id} on expense ${expenseId} has an invalid amount.`);
      }
      shareSum += amt;
    }

    if (shareSum !== expenseAmount) {
      return refuse(`Shares on expense ${expenseId} sum to ${shareSum}, expected ${expenseAmount}.`);
    }

    const kind = strProp(afterExp, F.kind);
    if (kind === "transfer" && shareNodes.length !== 1) {
      return refuse(`Settle-up transfer ${expenseId} must have exactly one share (got ${shareNodes.length}).`);
    }
  }

  return null;
}
