import { describe, expect, test } from "bun:test";
import { ANA_LOGIN, openKittyStore } from "./kb-harness.ts";
import type { ValidationWrite, KbNode, NodeId, NodeWrite } from "kb-ext-sdk";
import { KITTY_REFUSAL_PREFIX, kittyRefusal } from "../../extensions/kitty/kitty/check.ts";
import {
  buildAddExpenseBatch,
  buildEditExpenseBatch,
  decodeExpense,
} from "../../extensions/kitty/kitty/ledger.ts";
import { computeBalances } from "../../extensions/kitty/kitty/money.ts";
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

function makeCall(graph: readonly KbNode[], writes: readonly NodeWrite[]): ValidationWrite {
  const byId = new Map(graph.map((n) => [n.id, n]));
  const final = new Map(byId);
  for (const { before, after } of writes) {
    if (after) final.set(after.id, after);
    else if (before) final.delete(before.id);
  }
  return { writes, before: { get: (id) => byId.get(id) }, after: (id) => final.get(id) };
}

describe("Kitty ledger check", () => {
  test("an audit can hold a personal note, but a script cannot change it and an import cannot add a negative item", async () => {
    const store = await openKittyStore();
    const call = (action: string, input: Record<string, unknown>) => store.call(ANA_LOGIN, action, input);
    try {
      const added = await call("ext.kitty.add", {
        groupId: "g.stuff", description: "Dinner", origAmount: 2400, payerId: "m.sam",
        shares: [{ memberId: "m.alex", weight: 1 }],
      });
      expect(added.status).toBe("succeeded");
      const { expenseId } = added.output as { expenseId: string };
      const changed = await call("ext.kitty.edit", { expenseId, patch: { description: "Dinner for two" } });
      expect(changed.status).toBe("succeeded");
      const { editId } = changed.output as { editId: string };
      const id = "n.personal";
      expect((await call("node.add", { id, parent: editId, text: "My note" })).status).toBe("succeeded");
      const update = (subject: string) => store.call(ANA_LOGIN, "node.update", { id: subject, text: "Updated" }, {
        approved: true, script: { subject, grant: { reads: "subject", actions: ["node.update"] } },
      });
      expect((await update(id)).status).toBe("succeeded");
      expect((await update(editId)).message).toContain("locked by kitty");
      expect((await call("node.delete", { id })).status).toBe("succeeded");
      expect(await call("node.addTree", { parent: null, outline: "- Food #kitty-item\n  - Item amount:: -1" }))
        .toMatchObject({ status: "failed", details: { decidedBy: { plugin: "kitty" } } });
    } finally {
      await store.stop();
    }
  }, 30000);

  test("an old amount, split or item error does not block a note or an unrelated edit", () => {
    const expense = confirmedExpense("e", -2, ["s"]);
    const share = shareNode("s", "e", "m", -2);
    const item = makeNode("food", "Food", { "sys.f.type": [{t:"ref", v:T.item}], [F.itemAmount]: [{t:"num",v:-2}] });
    const edit = editNode("audit", "e", "edit");
    for (const parent of [expense, share, item, edit]) {
      const note = makeNode("note", "memo", {});
      const withNote = {
        ...parent,
        children: [...parent.children, note.id],
        props: { ...parent.props, "sys.f.changedByOthers": [{ t: "bool" as const, v: true }] },
      };
      expect(kittyRefusal(makeCall([expense, share, item, edit], [
        { before: parent, after: withNote }, { before: undefined, after: note },
      ]))).toBeNull();
    }
    expect(kittyRefusal(makeCall([expense, share], [
      { before: expense, after: { ...expense, text: "Reworded", children: ["s", edit.id] } },
      { before: undefined, after: edit },
    ]))).toBeNull();
    const worse = confirmedExpense("e", -3, ["s", edit.id]);
    expect(kittyRefusal(makeCall([expense, share], [
      { before: expense, after: worse }, { before: undefined, after: edit },
    ]))).toContain("positive integer");
    expect(kittyRefusal(makeCall([item], [
      { before: item, after: { ...item, props: { ...item.props, [F.itemAmount]: [{t:"num",v:-3}] } } },
    ]))).toContain("minor units");
  });

  test("old expenses without a status count in the ledger and still require an audit", () => {
    const { [F.status]: _, ...props } = confirmedExpense("e", 12, ["s"]).props;
    const before = makeNode("e", "Dinner", props, ["s"]);
    const share = shareNode("s", "e", "m", 12);
    const check = (after?: KbNode) => kittyRefusal(makeCall([before, share], [{ before, after }]));
    expect(check({ ...before, children: ["s", "note"] })).toBeNull();
    expect(check({ ...before, text: "Changed" })).toContain("without a #kitty-edit");
    expect(check()).toContain("cannot be deleted");
    expect(check({ ...before, props: { ...props, [F.createdBy]: [{ t: "ref", v: "m.other" }] } }))
      .toContain("without a #kitty-edit");
  });

  test("a changed split still has to balance even with an audit row", () => {
    const expense = confirmedExpense("e", 10, ["s"]);
    const share = shareNode("s", "e", "m", 8);
    const edit = editNode("audit", "e", "edit");
    const change = (amount: number) => kittyRefusal(makeCall([expense, share], [
      { before: expense, after: { ...expense, children: ["s", edit.id] } },
      { before: share, after: shareNode("s", "e", "m", amount) },
      { before: undefined, after: edit },
    ]));
    expect(change(9)).toContain("sum to 9");
    expect(change(10)).toBeNull();
  });

  test("an ordinary write cannot detach, delete or rewrite an audit", () => {
    const expense = confirmedExpense("e", 12, ["s", "audit"]);
    const share = shareNode("s", "e", "m", 12);
    const edit = editNode("audit", "e", "edit");
    for (const write of [
      { before: edit, after: undefined },
      { before: edit, after: { ...edit, text: "Changed" } },
      { before: edit, after: { ...edit, props: { ...edit.props, [F.editChanges]: [] } } },
      { before: edit, after: { ...edit, props: { ...edit.props, "sys.f.type": [] } } },
      { before: expense, after: { ...expense, children: ["s"] } },
    ]) expect(kittyRefusal(makeCall([expense, share, edit], [write]))).toContain("immutable");
  });

  test("accepts adding a new confirmed expense whose shares sum exactly", () => {
    const exp = confirmedExpense("e.1", 3000, ["s.1", "s.2"]);
    const s1 = shareNode("s.1", "e.1", "m.ana", 1500);
    const s2 = shareNode("s.2", "e.1", "m.bo", 1500);
    const call = makeCall([], [
      { before: undefined, after: exp },
      { before: undefined, after: s1 },
      { before: undefined, after: s2 },
    ]);
    expect(kittyRefusal(call)).toBeNull();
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
    const msg = kittyRefusal(call);
    expect(msg).toStartWith(KITTY_REFUSAL_PREFIX);
    expect(msg).toContain("sum to 2900, expected 3000");
  });

  test("refuses negative expense amounts and negative share amounts", () => {
    const negExp = confirmedExpense("e.neg", -500, ["s.1"]);
    const s1 = shareNode("s.1", "e.neg", "m.ana", -500);
    const negMsg = kittyRefusal(
      makeCall([], [
        { before: undefined, after: negExp },
        { before: undefined, after: s1 },
      ]),
    );
    expect(negMsg).toStartWith(KITTY_REFUSAL_PREFIX);
    expect(negMsg).toContain("positive integer");

    const okExp = confirmedExpense("e.ok", 1000, ["s.a", "s.b"]);
    const badShare = shareNode("s.a", "e.ok", "m.ana", -100);
    const bigShare = shareNode("s.b", "e.ok", "m.bo", 1100);
    const badShareMsg = kittyRefusal(
      makeCall([], [
        { before: undefined, after: okExp },
        { before: undefined, after: badShare },
        { before: undefined, after: bigShare },
      ]),
    );
    expect(badShareMsg).toStartWith(KITTY_REFUSAL_PREFIX);
    expect(badShareMsg).toContain("non-negative integer");
  });

  test("refuses a raw kb set / edit on a confirmed expense without a #kitty-edit in the same tx", () => {
    const s1 = shareNode("s.1", "e.1", "m.ana", 1500);
    const s2 = shareNode("s.2", "e.1", "m.bo", 1500);
    const beforeExp = confirmedExpense("e.1", 3000, ["s.1", "s.2"]);
    const afterExp = makeNode(beforeExp.id, "Renamed without edit", beforeExp.props, beforeExp.children);

    const call = makeCall([beforeExp, s1, s2], [{ before: beforeExp, after: afterExp }]);
    const msg = kittyRefusal(call);
    expect(msg).toStartWith(KITTY_REFUSAL_PREFIX);
    expect(msg).toContain("without a #kitty-edit record");
  });

  test("a dangling share link cannot hide an edit, a deletion or a purge", () => {
    const share = shareNode("old", "gone", "member", 0);
    const parent = confirmedExpense("real", 100, [share.id]);
    const other = confirmedExpense("other", 100, []);
    for (const after of [undefined, { ...share, text: "New name" }]) {
      const write = { before: share, after };
      expect(kittyRefusal(makeCall([share, parent, other], [write, { before: other, after: other }])))
        .toContain("Edit the split in Kitty");
      expect(kittyRefusal(makeCall([share, parent], [write, { before: parent, after: parent }])))
        .toContain("without a #kitty-edit");
    }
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
    expect(kittyRefusal(call)).toContain("without a #kitty-edit record");
  });

  test("refuses deleting a confirmed expense or modifying/deleting an existing #kitty-edit", () => {
    const exp = confirmedExpense("e.1", 3000, ["s.1"]);
    const s1 = shareNode("s.1", "e.1", "m.ana", 3000);
    const delExpMsg = kittyRefusal(makeCall([exp, s1], [{ before: exp, after: undefined }]));
    expect(delExpMsg).toStartWith(KITTY_REFUSAL_PREFIX);
    expect(delExpMsg).toContain("cannot be deleted");

    const ed = editNode("ed.1", "e.1", "edit");
    const delEditMsg = kittyRefusal(makeCall([exp, s1, ed], [{ before: ed, after: undefined }]));
    expect(delEditMsg).toStartWith(KITTY_REFUSAL_PREFIX);
    expect(delEditMsg).toContain("immutable");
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
      kittyRefusal(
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
      kittyRefusal(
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
      kittyRefusal(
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
      kittyRefusal(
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

  test("refuses moving/reparenting a confirmed expense out of its #kitty-group (to another node or root)", () => {
    const s1 = shareNode("s.1", "e.1", "m.ana", 1500);
    const s2 = shareNode("s.2", "e.1", "m.bo", 1500);
    const exp = confirmedExpense("e.1", 3000, ["s.1", "s.2"]);
    const groupBefore = makeNode(
      "g.lisbon",
      "Lisbon trip",
      {
        "sys.f.type": [{ t: "ref", v: T.group }],
        [F.currency]: [{ t: "str", v: "EUR" }],
      },
      ["e.1"],
    );
    const groupAfter = makeNode("g.lisbon", "Lisbon trip", groupBefore.props, []);
    const bucketBefore = makeNode("n.bucket", "Scratch bucket", {}, []);
    const bucketAfter = makeNode("n.bucket", "Scratch bucket", {}, ["e.1"]);

    // 1. Reparent under another node
    const moveToBucket = makeCall(
      [groupBefore, bucketBefore, exp, s1, s2],
      [
        { before: groupBefore, after: groupAfter },
        { before: bucketBefore, after: bucketAfter },
        { before: exp, after: exp },
      ],
    );
    expect(kittyRefusal(moveToBucket)).toBe(
      "Kept by Kitty — change it in Kitty. Moving an expense would take it out of Lisbon trip.",
    );

    // 2. Detach to root (removed from group children, no new parent)
    const detachToRoot = makeCall(
      [groupBefore, exp, s1, s2],
      [
        { before: groupBefore, after: groupAfter },
        { before: exp, after: exp },
      ],
    );
    expect(kittyRefusal(detachToRoot)).toBe(
      "Kept by Kitty — change it in Kitty. Moving an expense would take it out of Lisbon trip.",
    );
  });

  test("allows reordering confirmed expenses within the same #kitty-group", () => {
    const s1 = shareNode("s.1", "e.1", "m.ana", 1500);
    const s2 = shareNode("s.2", "e.2", "m.bo", 2000);
    const exp1 = confirmedExpense("e.1", 1500, ["s.1"]);
    const exp2 = confirmedExpense("e.2", 2000, ["s.2"]);
    const groupBefore = makeNode(
      "g.lisbon",
      "Lisbon trip",
      { "sys.f.type": [{ t: "ref", v: T.group }] },
      ["e.1", "e.2"],
    );
    const groupAfter = makeNode("g.lisbon", "Lisbon trip", groupBefore.props, ["e.2", "e.1"]);

    const reorder = makeCall(
      [groupBefore, exp1, exp2, s1, s2],
      [{ before: groupBefore, after: groupAfter }],
    );
    expect(kittyRefusal(reorder)).toBeNull();
  });

  test("allows owner notes (non-Kitty nodes) under a confirmed expense and ignores them in balances", () => {
    const s1 = shareNode("s.1", "e.1", "m.ana", 1500);
    const s2 = shareNode("s.2", "e.1", "m.bo", 1500);
    const expBefore = confirmedExpense("e.1", 3000, ["s.1", "s.2"]);
    const note = makeNode("n.note1", "Ask Ana for receipt copy", {}, []);
    const expWithNote = confirmedExpense("e.1", 3000, ["s.1", "s.2", "n.note1"]);

    // Adding an owner note as child of confirmed expense is allowed
    expect(
      kittyRefusal(
        makeCall(
          [expBefore, s1, s2],
          [
            { before: expBefore, after: expWithNote },
            { before: undefined, after: note },
          ],
        ),
      ),
    ).toBeNull();

    // Editing the owner note is allowed
    const noteEdited = makeNode("n.note1", "Got receipt copy", {}, []);
    expect(
      kittyRefusal(makeCall([expWithNote, s1, s2, note], [{ before: note, after: noteEdited }])),
    ).toBeNull();

    // Deleting the owner note is allowed
    expect(
      kittyRefusal(
        makeCall(
          [expWithNote, s1, s2, noteEdited],
          [
            { before: expWithNote, after: expBefore },
            { before: noteEdited, after: undefined },
          ],
        ),
      ),
    ).toBeNull();

    // Decoding the expense and computing balances ignores the owner note child
    const byId = new Map<NodeId, KbNode>([
      [expWithNote.id, expWithNote],
      [s1.id, s1],
      [s2.id, s2],
      [note.id, note],
    ]);
    const decoded = decodeExpense(
      expWithNote,
      "g.lisbon",
      (id) => byId.get(id),
      (id) => (id === "m.ana" ? "Ana" : "Bo"),
    );
    expect(decoded).not.toBeNull();
    expect(decoded!.shares).toHaveLength(2);
    const balances = computeBalances(["m.ana", "m.bo"], [decoded!]);
    expect(balances.find((b) => b.memberId === "m.ana")?.net).toBe(1500);
    expect(balances.find((b) => b.memberId === "m.bo")?.net).toBe(-1500);
  });

  test("refuses editing #kitty-share text on a confirmed expense without a #kitty-edit", () => {
    const s1 = shareNode("s.1", "e.1", "m.ana", 1500);
    const s2 = shareNode("s.2", "e.1", "m.bo", 1500);
    const exp = confirmedExpense("e.1", 3000, ["s.1", "s.2"]);
    const s1Retitled = makeNode(s1.id, "Forged share label", s1.props, s1.children);

    const msg = kittyRefusal(makeCall([exp, s1, s2], [{ before: s1, after: s1Retitled }]));
    expect(msg).toStartWith(KITTY_REFUSAL_PREFIX);
    expect(msg).toContain("without a #kitty-edit record");
  });

  test("refuses reparenting a #kitty-share off a confirmed expense", () => {
    const s1 = shareNode("s.1", "e.1", "m.ana", 1500);
    const s2 = shareNode("s.2", "e.1", "m.bo", 1500);
    const expBefore = confirmedExpense("e.1", 3000, ["s.1", "s.2"]);
    const expAfter = confirmedExpense("e.1", 3000, ["s.2"]);
    const bucketBefore = makeNode("n.bucket", "Other", {}, []);
    const bucketAfter = makeNode("n.bucket", "Other", {}, ["s.1"]);

    const msg = kittyRefusal(
      makeCall(
        [expBefore, s1, s2, bucketBefore],
        [
          { before: expBefore, after: expAfter },
          { before: bucketBefore, after: bucketAfter },
        ],
      ),
    );
    expect(msg).toStartWith(KITTY_REFUSAL_PREFIX);
    expect(msg).toContain("detach it from its expense");
  });

  test("accepts batches generated by buildAddExpenseBatch and buildEditExpenseBatch", () => {
    const members = [
      { id: "m.ana", name: "Ana", personId: null, payHandle: null },
      { id: "m.bo", name: "Bo", personId: null, payHandle: null },
    ];
    const addBatch = buildAddExpenseBatch({
      groupId: "g.1",
      expenseId: "e.batch",
      description: "Tram",
      date: "2026-05-16",
      amount: 1000,
      origAmount: 1000,
      origCurrency: "EUR",
      baseCurrency: "EUR",
      fxRate: 1,
      fxDate: "2026-05-16",
      fxSource: "same-currency",
      payerId: "m.ana",
      category: "Transport",
      via: "chat",
      kind: "expense",
      createdById: "m.ana",
      receiptAsset: null,
      members,
      shares: [
        { memberId: "m.ana", weight: 1, amount: 500 },
        { memberId: "m.bo", weight: 1, amount: 500 },
      ],
    });

    // Materialize the add batch into a ValidationWrite and validate the final writes
    const graph = new Map<NodeId, KbNode>();
    const addWrites: NodeWrite[] = [];
    for (const c of addBatch.calls) {
      if (c.action === "node.add") {
        const id = String(c.input["id"]);
        const props: Record<string, KbNode["props"][string]> = {
          "sys.f.type": ((c.input["tags"] as string[]) ?? []).map((t) => ({ t: "ref" as const, v: t })),
        };
        for (const p of (c.input["props"] as { field: string; value: KbNode["props"][string][number] }[]) ?? []) {
          props[p.field] = [...(props[p.field] ?? []), p.value];
        }
        const node = makeNode(id, String(c.input["text"] ?? ""), props, []);
        graph.set(id, node);
        const parentId = c.input["parent"] as string | undefined;
        if (parentId !== undefined && graph.has(parentId)) {
          const parent = graph.get(parentId)!;
          graph.set(parentId, makeNode(parent.id, parent.text, parent.props, [...parent.children, id]));
        }
      }
    }
    for (const node of graph.values()) {
      addWrites.push({ before: undefined, after: node });
    }
    expect(kittyRefusal(makeCall([], addWrites))).toBeNull();

    // Now decode and run buildEditExpenseBatch, materialize it, and validate the final writes
    const decoded = decodeExpense(
      graph.get("e.batch")!,
      "g.1",
      (id) => graph.get(id),
      (id) => members.find((m) => m.id === id)?.name,
    )!;
    const editBatch = buildEditExpenseBatch({
      keepAsNotes: new Set(),
      expense: decoded,
      patch: { amount: 1200, origAmount: 1200 },
      kind: "edit",
      via: "person",
      whoId: "m.ana",
      whoName: "Ana",
      when: "2026-05-16T12:00:00Z",
      prompt: null,
      members,
      baseCurrency: "EUR",
    })!;
    expect(editBatch).not.toBeNull();

    const afterGraph = new Map(graph);
    const touched = new Set<NodeId>();
    for (const c of editBatch.calls) {
      if (c.action === "node.update") {
        const id = String(c.input["id"]);
        const prev = afterGraph.get(id)!;
        const nextProps = { ...prev.props };
        for (const u of (c.input["unsetProps"] as { field: string }[]) ?? []) {
          delete nextProps[u.field];
        }
        for (const s of (c.input["setProps"] as { field: string; value: KbNode["props"][string][number] }[]) ?? []) {
          nextProps[s.field] = [...(nextProps[s.field] ?? []), s.value];
        }
        afterGraph.set(
          id,
          makeNode(id, typeof c.input["text"] === "string" ? c.input["text"] : prev.text, nextProps, prev.children),
        );
        touched.add(id);
      } else if (c.action === "node.add") {
        const id = String(c.input["id"]);
        const props: Record<string, KbNode["props"][string]> = {
          "sys.f.type": ((c.input["tags"] as string[]) ?? []).map((t) => ({ t: "ref" as const, v: t })),
        };
        for (const p of (c.input["props"] as { field: string; value: KbNode["props"][string][number] }[]) ?? []) {
          props[p.field] = [...(props[p.field] ?? []), p.value];
        }
        afterGraph.set(id, makeNode(id, String(c.input["text"] ?? ""), props, []));
        touched.add(id);
        const parentId = c.input["parent"] as string | undefined;
        if (parentId !== undefined && afterGraph.has(parentId)) {
          const parent = afterGraph.get(parentId)!;
          afterGraph.set(parentId, makeNode(parent.id, parent.text, parent.props, [...parent.children, id]));
          touched.add(parentId);
        }
      }
    }
    const editWrites: NodeWrite[] = [...touched].map((id) => ({
      before: graph.get(id),
      after: afterGraph.get(id),
    }));
    expect(kittyRefusal(makeCall([...graph.values()], editWrites))).toBeNull();
  });
});
