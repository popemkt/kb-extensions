import type { CommitCall, NodeId, NodeLike, PropValue } from "kb-ext-sdk";
import { NO_IDENTITY_MESSAGE, displayPersonId, isKnownPerson } from "./identity.ts";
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

function hasTag(node: NodeLike | undefined, tagId: NodeId): boolean {
  if (node === undefined) return false;
  const types = node.props["sys.f.type"] ?? [];
  return types.some((v) => v.t === "ref" && v.v === tagId);
}

function firstProp(node: NodeLike | undefined, fieldId: NodeId): PropValue | undefined {
  return node?.props[fieldId]?.[0];
}

function numProp(node: NodeLike | undefined, fieldId: NodeId): number | undefined {
  const v = firstProp(node, fieldId);
  return v?.t === "num" ? v.v : undefined;
}

function strProp(node: NodeLike | undefined, fieldId: NodeId): string | undefined {
  const v = firstProp(node, fieldId);
  return v?.t === "str" ? v.v : undefined;
}

function refProp(node: NodeLike | undefined, fieldId: NodeId): NodeId | undefined {
  const v = firstProp(node, fieldId);
  return v?.t === "ref" ? v.v : undefined;
}

function refList(node: NodeLike | undefined, fieldId: NodeId): NodeId[] {
  return (node?.props[fieldId] ?? [])
    .filter((v): v is { t: "ref"; v: NodeId } => v.t === "ref")
    .map((v) => v.v);
}

function personIdPropsDiffer(before: NodeLike | undefined, after: NodeLike | undefined): boolean {
  const a = JSON.stringify(before?.props[KITTY_FIELDS.personId] ?? []);
  const b = JSON.stringify(after?.props[KITTY_FIELDS.personId] ?? []);
  return a !== b;
}

/** Whether a commit creates, edits, or clears `kitty.f.personId` on any `#kitty-member`. */
export function commitTouchesMemberIdentity(call: CommitCall): boolean {
  for (const { before, after } of call.writes) {
    if (
      (hasTag(before, KITTY_TAGS.member) || hasTag(after, KITTY_TAGS.member)) &&
      personIdPropsDiffer(before, after)
    ) {
      return true;
    }
  }
  return false;
}

function propsDiffer(
  before: NodeLike,
  after: NodeLike,
  fields: readonly NodeId[],
  checkText: boolean,
): boolean {
  if (checkText && before.text !== after.text) return true;
  for (const f of fields) {
    const a = JSON.stringify(before.props[f] ?? []);
    const b = JSON.stringify(after.props[f] ?? []);
    if (a !== b) return true;
  }
  return false;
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
 * 6. #kitty-member person links (`kitty.f.personId`) can only be claimed/unclaimed by a known
 *    human caller through ext.kitty.claim / ext.kitty.unclaim, never overwriting or unlinking
 *    another person's link, and at most one member per person in each #kitty-group.
 */
export function kittyCommitRefusal(
  call: CommitCall,
  knownGroupIds: readonly NodeId[] = [],
): string | null {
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
  const expensesNeedingShareSumCheck = new Set<NodeId>();
  const groupsToCheckMemberUniqueness = new Set<NodeId>();
  const neededIdentityActions = new Set<"claim" | "unclaim">();

  // Pass 1: validate individual written nodes, immutability, negative amounts, and collect expenses
  for (const { before, after } of call.writes) {
    // 0a. Track #kitty-group member list changes for one-person-per-group uniqueness
    if (after !== undefined && hasTag(after, KITTY_TAGS.group)) {
      const beforeRefs = JSON.stringify(before?.props[KITTY_FIELDS.members] ?? []);
      const afterRefs = JSON.stringify(after.props[KITTY_FIELDS.members] ?? []);
      if (before === undefined || beforeRefs !== afterRefs) {
        groupsToCheckMemberUniqueness.add(after.id);
      }
    }

    // 0c. Validate #kitty-member personId writes
    if (
      (hasTag(before, KITTY_TAGS.member) || hasTag(after, KITTY_TAGS.member)) &&
      personIdPropsDiffer(before, after)
    ) {
      const rawAfter = after?.props[KITTY_FIELDS.personId] ?? [];
      if (
        rawAfter.length > 1 ||
        (rawAfter.length === 1 && (rawAfter[0]?.t !== "str" || rawAfter[0].v.trim().length === 0))
      ) {
        return refuse("A member's person link must be a single non-empty person id.");
      }

      const beforePid = strProp(before, KITTY_FIELDS.personId);
      const afterPid = strProp(after, KITTY_FIELDS.personId);
      const person = call.invocation.person;

      if (call.invocation.actor !== "human") {
        return refuse("Only a person can claim or unlink a Kitty member.");
      }
      if (!isKnownPerson(person)) {
        return refuse(NO_IDENTITY_MESSAGE);
      }

      if (afterPid !== undefined) {
        if (beforePid !== undefined && beforePid !== afterPid) {
          const label = after?.text.trim() || before?.text.trim() || after?.id || before?.id || "This member";
          return refuse(`${label} is already claimed by ${displayPersonId(beforePid)}.`);
        }
        if (afterPid !== person.id) {
          return refuse("You can only claim a member for yourself.");
        }
        neededIdentityActions.add("claim");
      } else if (beforePid !== undefined) {
        if (beforePid !== person.id) {
          return refuse("You can only unlink your own member.");
        }
        if (after !== undefined) {
          neededIdentityActions.add("unclaim");
        }
      }

      for (const gid of knownGroupIds) {
        groupsToCheckMemberUniqueness.add(gid);
      }
    }
    // 0. Prevent moving/reparenting a confirmed #kitty-expense out of its #kitty-group
    if (before !== undefined && hasTag(before, KITTY_TAGS.group)) {
      const afterChildren = new Set(after?.children ?? []);
      for (const childId of before.children) {
        if (afterChildren.has(childId)) continue;
        const childBefore = call.nodeOf(childId);
        if (
          childBefore !== undefined &&
          hasTag(childBefore, KITTY_TAGS.expense) &&
          strProp(childBefore, KITTY_FIELDS.status) === "confirmed"
        ) {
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

    // 0b. Prevent moving/reparenting a #kitty-share out of a confirmed #kitty-expense
    if (
      before !== undefined &&
      hasTag(before, KITTY_TAGS.expense) &&
      strProp(before, KITTY_FIELDS.status) === "confirmed" &&
      after !== undefined
    ) {
      const afterChildren = new Set(after.children);
      for (const childId of before.children) {
        if (afterChildren.has(childId)) continue;
        const childBefore = call.nodeOf(childId);
        if (childBefore !== undefined && hasTag(childBefore, KITTY_TAGS.share)) {
          expensesNeedingShareSumCheck.add(before.id);
          expensesNeedingEdit.add(before.id);
          const childAfter = afterOf(childId);
          // Deletions of shares (e.g. during an audited split edit) have childAfter === undefined;
          // if the share still exists, it is being reparented off its expense.
          if (childAfter !== undefined) {
            return refuse("Moving a share would detach it from its expense.");
          }
        }
      }
    }

    // 1. Immutability of existing #kitty-edit records
    if (before !== undefined && hasTag(before, KITTY_TAGS.edit)) {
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
    if (after !== undefined && hasTag(after, KITTY_TAGS.item)) {
      const itemAmt = numProp(after, KITTY_FIELDS.itemAmount);
      if (itemAmt !== undefined && (!Number.isInteger(itemAmt) || itemAmt < 0)) {
        return refuse(`Receipt item ${after.id} amount must be a non-negative integer in minor units.`);
      }
    }

    // 3. Validate #kitty-expense writes
    const wasExpense = hasTag(before, KITTY_TAGS.expense);
    const isExpense = hasTag(after, KITTY_TAGS.expense);

    if (wasExpense && before !== undefined) {
      const wasConfirmed = strProp(before, KITTY_FIELDS.status) === "confirmed";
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
        expensesNeedingShareSumCheck.add(after.id);
      }
    }

    if (isExpense && after !== undefined) {
      const amount = numProp(after, KITTY_FIELDS.amount);
      if (amount === undefined || !Number.isInteger(amount) || amount <= 0) {
        return refuse(`Expense ${after.id} amount must be a positive integer in minor units.`);
      }
      const origAmount = numProp(after, KITTY_FIELDS.origAmount);
      if (origAmount !== undefined && (!Number.isInteger(origAmount) || origAmount <= 0)) {
        return refuse(`Expense ${after.id} original amount must be a positive integer in minor units.`);
      }
      const fxRate = numProp(after, KITTY_FIELDS.fxRate);
      if (fxRate !== undefined && (!Number.isFinite(fxRate) || fxRate <= 0)) {
        return refuse(`Expense ${after.id} FX rate must be a positive number.`);
      }
      const status = strProp(after, KITTY_FIELDS.status);
      if (status === "confirmed") {
        expensesNeedingShareSumCheck.add(after.id);
      }
    }

    // 4. Validate #kitty-share writes
    const wasShare = hasTag(before, KITTY_TAGS.share);
    const isShare = hasTag(after, KITTY_TAGS.share);

    if (isShare && after !== undefined) {
      const shareAmt = numProp(after, KITTY_FIELDS.shareAmount);
      if (shareAmt === undefined || !Number.isInteger(shareAmt) || shareAmt < 0) {
        return refuse(`Share ${after.id} amount must be a non-negative integer in minor units.`);
      }
      const weight = numProp(after, KITTY_FIELDS.weight);
      if (weight !== undefined && (!Number.isFinite(weight) || weight <= 0)) {
        return refuse(`Share ${after.id} weight must be positive.`);
      }
      const exact = numProp(after, KITTY_FIELDS.exactAmount);
      if (exact !== undefined && (!Number.isInteger(exact) || exact < 0)) {
        return refuse(`Share ${after.id} exact amount must be a non-negative integer.`);
      }
      const member = refProp(after, KITTY_FIELDS.member);
      if (member === undefined) {
        return refuse(`Share ${after.id} must reference a #kitty-member.`);
      }
      const parentId = refProp(after, KITTY_FIELDS.expense);
      if (parentId === undefined) {
        return refuse(`Share ${after.id} must reference its parent expense (${KITTY_FIELDS.expense}).`);
      }
      expensesNeedingShareSumCheck.add(parentId);
      const beforeParent = call.nodeOf(parentId);
      if (
        beforeParent !== undefined &&
        hasTag(beforeParent, KITTY_TAGS.expense) &&
        strProp(beforeParent, KITTY_FIELDS.status) === "confirmed"
      ) {
        // Creating, removing, or modifying a share (including its text) of an already-confirmed expense requires a #kitty-edit
        if (before === undefined || propsDiffer(before, after, GUARDED_SHARE_FIELDS, true)) {
          expensesNeedingEdit.add(parentId);
        }
      }
    } else if (wasShare && before !== undefined) {
      // Share was deleted or untagged
      const parentId = refProp(before, KITTY_FIELDS.expense);
      if (parentId !== undefined) {
        expensesNeedingShareSumCheck.add(parentId);
        const beforeParent = call.nodeOf(parentId);
        if (
          beforeParent !== undefined &&
          hasTag(beforeParent, KITTY_TAGS.expense) &&
          strProp(beforeParent, KITTY_FIELDS.status) === "confirmed"
        ) {
          expensesNeedingEdit.add(parentId);
        }
      }
    }
  }

  // Pass 2: verify every modified confirmed expense has a new #kitty-edit child in this same tx
  for (const expenseId of expensesNeedingEdit) {
    const afterExp = afterOf(expenseId);
    if (afterExp === undefined) {
      return refuse(`Confirmed expense ${expenseId} cannot be deleted; void it instead.`);
    }
    const edits = newEditsByExpense.get(expenseId) ?? [];
    const attached = edits.some((editNode) => afterExp.children.includes(editNode.id));
    if (!attached) {
      return refuse(`Confirmed expense ${expenseId} cannot be changed without a #kitty-edit record in the same transaction.`);
    }
  }

  // Pass 3: verify shares sum EXACTLY to expense amount on every affected confirmed expense
  for (const expenseId of expensesNeedingShareSumCheck) {
    const afterExp = afterOf(expenseId);
    if (afterExp === undefined || !hasTag(afterExp, KITTY_TAGS.expense)) continue;
    if (strProp(afterExp, KITTY_FIELDS.status) !== "confirmed") continue;

    const expenseAmount = numProp(afterExp, KITTY_FIELDS.amount);
    if (expenseAmount === undefined || !Number.isInteger(expenseAmount) || expenseAmount <= 0) {
      return refuse(`Confirmed expense ${expenseId} must have a positive integer amount.`);
    }

    const shareNodes: NodeLike[] = [];
    for (const childId of afterExp.children) {
      const child = afterOf(childId);
      if (child !== undefined && hasTag(child, KITTY_TAGS.share)) {
        shareNodes.push(child);
      }
    }

    if (shareNodes.length === 0) {
      return refuse(`Confirmed expense ${expenseId} must have at least one #kitty-share child.`);
    }

    let shareSum = 0;
    for (const share of shareNodes) {
      const amt = numProp(share, KITTY_FIELDS.shareAmount);
      if (amt === undefined || !Number.isInteger(amt) || amt < 0) {
        return refuse(`Share ${share.id} on expense ${expenseId} has an invalid amount.`);
      }
      shareSum += amt;
    }

    if (shareSum !== expenseAmount) {
      return refuse(`Shares on expense ${expenseId} sum to ${shareSum}, expected ${expenseAmount}.`);
    }

    const kind = strProp(afterExp, KITTY_FIELDS.kind);
    if (kind === "transfer" && shareNodes.length !== 1) {
      return refuse(`Settle-up transfer ${expenseId} must have exactly one share (got ${shareNodes.length}).`);
    }
  }

  // Pass 4: verify at most one member per person in each affected #kitty-group
  for (const groupId of groupsToCheckMemberUniqueness) {
    const groupAfter = afterOf(groupId);
    if (groupAfter === undefined || !hasTag(groupAfter, KITTY_TAGS.group)) continue;
    const seenByPerson = new Map<string, string>();
    const seenMemberIds = new Set<NodeId>();
    for (const memberId of refList(groupAfter, KITTY_FIELDS.members)) {
      if (seenMemberIds.has(memberId)) continue;
      seenMemberIds.add(memberId);
      const memberAfter = afterOf(memberId);
      const pid = strProp(memberAfter, KITTY_FIELDS.personId);
      if (pid === undefined || pid.trim().length === 0) continue;
      const existingName = seenByPerson.get(pid);
      if (existingName !== undefined) {
        const groupLabel = groupAfter.text.trim() || groupAfter.id;
        return refuse(`${displayPersonId(pid)} is already linked to ${existingName} in ${groupLabel}.`);
      }
      seenByPerson.set(pid, memberAfter?.text.trim() || memberId);
    }
  }

  // Pass 5: refuse direct edits of kitty.f.personId outside ext.kitty.claim / ext.kitty.unclaim
  for (const kind of neededIdentityActions) {
    const expectedAction = kind === "claim" ? "ext.kitty.claim" : "ext.kitty.unclaim";
    if (!call.within.some((frame) => frame.id === expectedAction)) {
      return refuse("Use Kitty to claim or unlink a member.");
    }
  }

  return null;
}
