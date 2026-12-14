import { describe, expect, test } from "bun:test";
import type { CommitCall, KbNode, NodeId, NodeWrite } from "kb-ext-sdk";
import { kittyCommitRefusal } from "../../extensions/kitty/kitty/guard.ts";
import { KITTY_FIELDS, KITTY_TAGS } from "../../extensions/kitty/kitty/model.ts";

const F = KITTY_FIELDS;
const T = KITTY_TAGS;

function makeNode(
  id: NodeId,
  text: string,
  props: KbNode["props"],
  children: NodeId[] = [],
): KbNode {
  return {
    id,
    text,
    props,
    children,
    createdAt: "2026-05-16T10:00:00Z",
    updatedAt: "2026-05-16T10:00:00Z",
  };
}

function confirmedExpense(id: NodeId, amount: number, shareIds: NodeId[], voided = false): KbNode {
  return makeNode(
    id,
    "Dinner",
    {
      "sys.f.type": [{ t: "ref", v: T.expense }],
      [F.date]: [{ t: "str", v: "2026-05-16" }],
      [F.amount]: [{ t: "num", v: amount }],
      [F.origAmount]: [{ t: "num", v: amount }],
      [F.origCurrency]: [{ t: "str", v: "EUR" }],
      [F.fxRate]: [{ t: "num", v: 1 }],
      [F.fxDate]: [{ t: "str", v: "2026-05-16" }],
      [F.fxSource]: [{ t: "str", v: "same-currency" }],
      [F.payer]: [{ t: "ref", v: "m.ana" }],
      [F.category]: [{ t: "str", v: "Food" }],
      [F.via]: [{ t: "str", v: "chat" }],
      [F.kind]: [{ t: "str", v: "expense" }],
      [F.status]: [{ t: "str", v: "confirmed" }],
      [F.voided]: [{ t: "bool", v: voided }],
    },
    shareIds,
  );
}

function shareNode(id: NodeId, expenseId: NodeId, memberId: NodeId, amount: number): KbNode {
  return makeNode(id, `${memberId}:${amount}`, {
    "sys.f.type": [{ t: "ref", v: T.share }],
    [F.expense]: [{ t: "ref", v: expenseId }],
    [F.member]: [{ t: "ref", v: memberId }],
    [F.weight]: [{ t: "num", v: 1 }],
    [F.shareAmount]: [{ t: "num", v: amount }],
  });
}

function editNode(id: NodeId, expenseId: NodeId, kind: "edit" | "revert" | "void" | "restore"): KbNode {
  return makeNode(id, `${kind} summary`, {
    "sys.f.type": [{ t: "ref", v: T.edit }],
    [F.expense]: [{ t: "ref", v: expenseId }],
    [F.editWhoName]: [{ t: "str", v: "Ana" }],
    [F.editWhen]: [{ t: "str", v: "2026-05-16T11:00:00Z" }],
    [F.editVia]: [{ t: "str", v: "person" }],
    [F.editChanges]: [{ t: "str", v: '[{"field":"amount","old":3000,"new":4000}]' }],
    [F.editKind]: [{ t: "str", v: kind }],
  });
}

function makeCall(graph: readonly KbNode[], writes: readonly NodeWrite[]): CommitCall {
  const byId = new Map(graph.map((n) => [n.id, n]));
  return {
    invocation: { id: "node.batch", input: {}, actor: "human", approved: true },
    action: { id: "node.batch", mode: { kind: "write" } },
    signal: new AbortController().signal,
    writes,
    nodeOf: (id) => byId.get(id),
  };
}

describe("Kitty commit guard", () => {
  test("accepts adding a new confirmed expense whose shares sum exactly", () => {
    const exp = confirmedExpense("e.1", 3000, ["s.1", "s.2"]);
    const s1 = shareNode("s.1", "e.1", "m.ana", 1500);
    const s2 = shareNode("s.2", "e.1", "m.bo", 1500);
    const call = makeCall([], [
      { before: undefined, after: exp },
      { before: undefined, after: s1 },
      { before: undefined, after: s2 },
    ]);
    expect(kittyCommitRefusal(call)).toBeNull();
  });

  test("refuses shares that do not sum to expense amount", () => {
    const exp = confirmedExpense("e.1", 3000, ["s.1", "s.2"]);
    const s1 = shareNode("s.1", "e.1", "m.ana", 1500);
    const s2 = shareNode("s.2", "e.1", "m.bo", 1400);
    const call = makeCall([], [
      { before: undefined, after: exp },
      { before: undefined, after: s1 },
      { before: undefined, after: s2 },
    ]);
    expect(kittyCommitRefusal(call)).toContain("sum to 2900, expected 3000");
  });

  test("refuses negative expense amounts and negative share amounts", () => {
    const negExp = confirmedExpense("e.neg", -500, ["s.1"]);
    const s1 = shareNode("s.1", "e.neg", "m.ana", -500);
    expect(
      kittyCommitRefusal(
        makeCall([], [
          { before: undefined, after: negExp },
          { before: undefined, after: s1 },
        ]),
      ),
    ).toContain("positive integer");

    const okExp = confirmedExpense("e.ok", 1000, ["s.a", "s.b"]);
    const badShare = shareNode("s.a", "e.ok", "m.ana", -100);
    const bigShare = shareNode("s.b", "e.ok", "m.bo", 1100);
    expect(
      kittyCommitRefusal(
        makeCall([], [
          { before: undefined, after: okExp },
          { before: undefined, after: badShare },
          { before: undefined, after: bigShare },
        ]),
      ),
    ).toContain("non-negative integer");
  });

  test("refuses a raw kb set / edit on a confirmed expense without a #kitty-edit in the same tx", () => {
    const s1 = shareNode("s.1", "e.1", "m.ana", 1500);
    const s2 = shareNode("s.2", "e.1", "m.bo", 1500);
    const beforeExp = confirmedExpense("e.1", 3000, ["s.1", "s.2"]);
    const afterExp = makeNode(beforeExp.id, "Renamed without edit", beforeExp.props, beforeExp.children);

    const call = makeCall([beforeExp, s1, s2], [{ before: beforeExp, after: afterExp }]);
    expect(kittyCommitRefusal(call)).toContain("without a #kitty-edit record");
  });

  test("refuses a raw kb set on a #kitty-share of a confirmed expense without a #kitty-edit", () => {
    const s1 = shareNode("s.1", "e.1", "m.ana", 1500);
    const s2 = shareNode("s.2", "e.1", "m.bo", 1500);
    const exp = confirmedExpense("e.1", 3000, ["s.1", "s.2"]);
    const s1After = shareNode("s.1", "e.1", "m.ana", 2000);
    const s2After = shareNode("s.2", "e.1", "m.bo", 1000);

    // Even when shares still sum to 3000, changing shares without a #kitty-edit is refused!
    const call = makeCall(
      [exp, s1, s2],
      [
        { before: s1, after: s1After },
        { before: s2, after: s2After },
      ],
    );
    expect(kittyCommitRefusal(call)).toContain("without a #kitty-edit record");
  });

  test("refuses deleting a confirmed expense or modifying/deleting an existing #kitty-edit", () => {
    const exp = confirmedExpense("e.1", 3000, ["s.1"]);
    const s1 = shareNode("s.1", "e.1", "m.ana", 3000);
    expect(kittyCommitRefusal(makeCall([exp, s1], [{ before: exp, after: undefined }]))).toContain(
      "cannot be deleted",
    );

    const ed = editNode("ed.1", "e.1", "edit");
    expect(kittyCommitRefusal(makeCall([exp, s1, ed], [{ before: ed, after: undefined }]))).toContain(
      "immutable",
    );
  });

  test("accepts proper edit, revert, void, and restore with #kitty-edit in the same tx", () => {
    const s1 = shareNode("s.1", "e.1", "m.ana", 1500);
    const s2 = shareNode("s.2", "e.1", "m.bo", 1500);
    const exp = confirmedExpense("e.1", 3000, ["s.1", "s.2"]);

    // 1. Proper edit (amount 3000 -> 4000, shares 2000+2000, + #kitty-edit)
    const expEdited = confirmedExpense("e.1", 4000, ["s.1", "s.2", "ed.1"]);
    const s1Edited = shareNode("s.1", "e.1", "m.ana", 2000);
    const s2Edited = shareNode("s.2", "e.1", "m.bo", 2000);
    const ed1 = editNode("ed.1", "e.1", "edit");
    expect(
      kittyCommitRefusal(
        makeCall(
          [exp, s1, s2],
          [
            { before: exp, after: expEdited },
            { before: s1, after: s1Edited },
            { before: s2, after: s2Edited },
            { before: undefined, after: ed1 },
          ],
        ),
      ),
    ).toBeNull();

    // 2. Proper revert (amount 4000 -> 3000, shares 1500+1500, + new revert #kitty-edit)
    const expReverted = confirmedExpense("e.1", 3000, ["s.1", "s.2", "ed.1", "ed.2"]);
    const ed2 = editNode("ed.2", "e.1", "revert");
    expect(
      kittyCommitRefusal(
        makeCall(
          [expEdited, s1Edited, s2Edited, ed1],
          [
            { before: expEdited, after: expReverted },
            { before: s1Edited, after: s1 },
            { before: s2Edited, after: s2 },
            { before: undefined, after: ed2 },
          ],
        ),
      ),
    ).toBeNull();

    // 3. Proper void (+ void #kitty-edit)
    const expVoided = confirmedExpense("e.1", 3000, ["s.1", "s.2", "ed.1", "ed.2", "ed.3"], true);
    const ed3 = editNode("ed.3", "e.1", "void");
    expect(
      kittyCommitRefusal(
        makeCall(
          [expReverted, s1, s2, ed1, ed2],
          [
            { before: expReverted, after: expVoided },
            { before: undefined, after: ed3 },
          ],
        ),
      ),
    ).toBeNull();

    // 4. Proper restore (+ restore #kitty-edit)
    const expRestored = confirmedExpense(
      "e.1",
      3000,
      ["s.1", "s.2", "ed.1", "ed.2", "ed.3", "ed.4"],
      false,
    );
    const ed4 = editNode("ed.4", "e.1", "restore");
    expect(
      kittyCommitRefusal(
        makeCall(
          [expVoided, s1, s2, ed1, ed2, ed3],
          [
            { before: expVoided, after: expRestored },
            { before: undefined, after: ed4 },
          ],
        ),
      ),
    ).toBeNull();
  });
});
