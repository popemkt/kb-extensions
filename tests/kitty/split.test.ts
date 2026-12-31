import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import type { KbNode } from "kb-ext-sdk";
import { ANA_LOGIN, cli, openKittyStore, type CallOptions, type KittyTestStore } from "./kb-harness.ts";
import { KITTY_FIELDS as F, KITTY_TAGS as T } from "../../extensions/kitty/kitty/model.ts";
import manifest from "../../extensions/kitty/kitty.manifest.json";

// Exercise the ledger check itself through every write path. With the full
// manifest, permission stops most of these first (covered in locks.test.ts).
const checking = { ...manifest, locks: { fields: manifest.locks.fields } };

const ref = (v: string) => ({ t: "ref", v });
const sam = { memberId: "m.sam", weight: 1 };
const alex = { memberId: "m.alex", weight: 1 };

for (const backend of ["jsonl", "sqlite"] as const) for (const trash of [true, false]) {
  describe(`${backend}, Trash ${trash ? "on" : "off"}`, () => {
    let store: KittyTestStore;
    const call = (id: string, input: Record<string, unknown>, opts?: CallOptions) =>
      store.call(ANA_LOGIN, id, input, opts);
    const get = async (id: string) =>
      ((await call("node.get", { id, depth: 0 })).output as { node: KbNode }).node;
    const add = async (origAmount: number) => {
      const added = await call("ext.kitty.add", {
        groupId: "g.stuff", description: "Dinner", origAmount, payerId: sam.memberId, shares: [alex, sam],
      });
      expect(added.status).toBe("succeeded");
      return added.output as { expenseId: string; shareIds: [string, string] };
    };

    beforeAll(async () => {
      store = await openKittyStore({ backend, manifest: checking });
      expect((await call("field.define", { id: "f.note", name: "Note" })).status).toBe("succeeded");
      const field = "sys.f.trash.enabled";
      expect((await call("node.update", {
        id: "sys.extension.core", unsetProps: [{ field }], setProps: [{ field, value: { t: "bool", v: trash } }],
      })).status).toBe("succeeded");
    }, 30000);
    afterAll(async () => store?.stop());

    // The page undoes a field or tag change with node.update. It undoes a
    // removal with node.restore or node.putBack, depending on Trash.
    async function refused(action: string, input: Record<string, unknown>, subject: string) {
      const script = { subject, grant: { reads: "subject", actions: [action] } };
      const scripted = await call(action, input, { script, approved: true });
      expect(scripted).toMatchObject({ status: "failed", code: "forbidden" });
      for (const result of [
        await call("node.batch", { calls: [{ action, input }] }),
        await call(action, input),
      ]) expect(result).toMatchObject({ status: "failed", details: { decidedBy: { plugin: "kitty" } } });
    }

    for (const cents of [1, 2400]) test(`an audited split drops a share on ${cents}¢ and undo cannot put it back`, async () => {
      const { expenseId, shareIds: [removed, kept] } = await add(cents);
      const { id, text, props, createdAt, updatedAt } = await get(removed);
      const snapshot = { id, text, props, createdAt, updatedAt, children: [] };
      expect(snapshot.props[F.shareAmount]?.[0]?.v).toBe(Math.floor(cents / 2));
      expect((await call("node.update", { id: removed, parent: null })).message).toContain("detach");
      expect((await call("node.delete", { id: removed })).message).toContain("#kitty-edit");
      const edit = await call("ext.kitty.edit", { expenseId, patch: { shares: [sam] } });
      expect(edit.status).toBe("succeeded");
      const { editId } = edit.output as { editId: string };
      if (trash) {
        // Shares dropped before this release still carry their tag in Trash.
        expect((await call("extension.switch", { name: "kitty", on: false })).status).toBe("succeeded");
        expect((await call("node.update", {
          id: removed, setProps: [{ field: "sys.f.type", value: ref(T.share) }],
        })).status).toBe("succeeded");
        expect((await call("extension.switch", { name: "kitty", on: true })).status).toBe("succeeded");
        await refused("node.restore", { id: removed }, removed);
      } else await refused("node.putBack", { nodes: [snapshot], parent: expenseId }, expenseId);
      const expense = await call("node.get", { id: expenseId, depth: 1 });
      const { children } = (expense.output as { node: { children: KbNode[] } }).node;
      expect(children.map((row) => row.id).sort()).toEqual([kept, editId].sort());
      expect((await get(kept)).props[F.shareAmount]?.[0]?.v).toBe(cents);
      if (cents === 1) {
        expect((await call("ext.kitty.edit", { expenseId, patch: { origAmount: 2400 } })).status).toBe("succeeded");
        expect((await get(kept)).props[F.shareAmount]?.[0]?.v).toBe(2400);
      }
    });

    if (!trash) test("a personal field alone keeps a removed share as a note", async () => {
      const { expenseId, shareIds: [id] } = await add(2500);
      const value = { t: "str", v: "Remember this" };
      expect((await call("node.update", { id, setProps: [{ field: "f.note", value }] })).status).toBe("succeeded");
      expect((await call("ext.kitty.edit", { expenseId, patch: { shares: [sam] } })).status).toBe("succeeded");
      expect((await get(id)).props["f.note"]).toEqual([value]);
    });

    test("Undo of a weights-only edit uses the old split calculation", async () => {
      const { expenseId } = await add(705);
      const edit = await call("ext.kitty.edit", { expenseId, patch: { shares: [sam] } });
      const { editId } = edit.output as { editId: string };
      const history = [{ field: "shares", old: { "m.alex": 1, "m.sam": 1 }, new: { "m.sam": 1 } }];
      expect((await call("extension.switch", { name: "kitty", on: false })).status).toBe("succeeded");
      try {
        expect((await call("node.update", {
          id: editId, unsetProps: [{ field: F.editChanges }],
          setProps: [{ field: F.editChanges, value: { t: "str", v: JSON.stringify(history) } }],
        })).status).toBe("succeeded");
      } finally {
        expect((await call("extension.switch", { name: "kitty", on: true })).status).toBe("succeeded");
      }
      expect((await call("ext.kitty.revert", { expenseId, editId })).status).toBe("succeeded");
      const out = (await call("node.get", { id: expenseId, depth: 1 })).output as { node: { children: KbNode[] } };
      const amounts = out.node.children.filter((row) => row.props[F.member])
        .map(({ props }) => [props[F.member]?.[0]?.v, props[F.shareAmount]?.[0]?.v]);
      expect(Object.fromEntries(amounts)).toEqual({ "m.sam": 353, "m.alex": 352 });
    });

    for (const position of ["first", "last", "missing link"]) test(`repair of a share with a bad link (${position})`, async () => {
      const duplicate = position !== "missing link";
      const { expenseId, shareIds } = await add(duplicate ? 2600 : 1);
      // An earlier Kitty let a note join a split as a second, zero share for Alex.
      const id = duplicate ? "extra." + position : shareIds[0];
      const draft = "other." + id;
      expect((await call("node.add", {
        id: draft, text: "Draft", parent: null, tags: [T.expense],
        props: [{ field: F.amount, value: { t: "num", v: 1 } }, { field: F.status, value: { t: "str", v: "draft" } }],
      })).status).toBe("succeeded");
      expect((await call("extension.switch", { name: "kitty", on: false })).status).toBe("succeeded");
      try {
        if (duplicate) {
          expect((await call("node.add", {
            id, text: "Extra", parent: expenseId, position: position === "first" ? 0 : 2, tags: [T.share], props: [
              { field: F.expense, value: ref(draft) },
              { field: F.member, value: ref(alex.memberId) },
              { field: F.shareAmount, value: { t: "num", v: 0 } },
            ],
          })).status).toBe("succeeded");
        } else {
          expect((await call("node.update", { id, unsetProps: [{ field: F.expense }] })).status).toBe("succeeded");
        }
      } finally {
        expect((await call("extension.switch", { name: "kitty", on: true })).status).toBe("succeeded");
      }
      if (duplicate) {
        for (const row of [shareIds[0], id]) {
          expect((await call("node.update", {
            id: row, setProps: [{ field: "f.note", value: { t: "str", v: "Mine " + row } }],
          })).status).toBe("succeeded");
          expect((await call("node.add", { id: "note." + row, parent: row, text: "Child " + row })).status).toBe("succeeded");
        }
      }
      const field = F.shareAmount;
      const input = { id, unsetProps: [{ field }], setProps: [{ field, value: { t: "num", v: 123 } }] };
      await refused("node.update", input, id);
      expect((await cli(store, "set", id, field, "123")).message).toContain("Edit the split in Kitty");
      const unrelated = await call("node.batch", { calls: [
        { action: "node.update", input },
        { action: "node.update", input: { id: draft, text: "Unrelated" } },
      ] });
      expect(unrelated.message).toContain("Edit the split in Kitty");
      expect((await get(id)).props[field]?.[0]?.v).toBe(0);

      const repair = await call("ext.kitty.edit", { expenseId, patch: { shares: [alex, sam] } });
      expect(repair.status, repair.message).toBe("succeeded");
      const kept = await get(shareIds[0]);
      expect(kept.props[F.expense]).toEqual([ref(expenseId)]);
      if (!duplicate) return;
      const { editId } = repair.output as { editId: string };
      const children = async (parent: string) => {
        const out = (await call("node.get", { id: parent, depth: 1 })).output as { node: { children: KbNode[] } };
        return out.node.children.map((row) => row.id);
      };
      expect(await children(expenseId)).toEqual(expect.arrayContaining([...shareIds, editId]));
      expect(kept.props[F.shareAmount]).toEqual([{ t: "num", v: 1300 }]);
      expect(kept.props["sys.f.type"]).toContainEqual(ref(T.share));
      expect(await children(trash ? "sys.trash" : expenseId)).toContain(id);
      const retired = await get(id);
      expect(retired.text).toBe("Extra");
      expect(retired.props["sys.f.type"] ?? []).not.toContainEqual(ref(T.share));
      if (!trash) expect(Object.keys(retired.props)).toEqual(["f.note"]);
      for (const row of [kept, retired]) {
        expect(row.props["f.note"]).toEqual([{ t: "str", v: "Mine " + row.id }]);
        expect(await children(row.id)).toEqual(["note." + row.id]);
        expect((await get("note." + row.id)).text).toBe("Child " + row.id);
      }
      const changes = JSON.parse(String((await get(editId)).props[F.editChanges]?.[0]?.v));
      expect(changes).toMatchObject([{ field: "shares", previousShares: expect.arrayContaining([
        expect.objectContaining({ id: kept.id, memberId: alex.memberId, amount: 1300 }),
        expect.objectContaining({ id, memberId: alex.memberId, amount: 0 }),
      ]) }]);
    }, 30000);

    for (const draft of [false, true]) test(`a note cannot join the split by naming a ${draft ? "draft" : "confirmed"} expense`, async () => {
      const { expenseId } = await add(2400);
      const parent = draft ? "draft" : expenseId;
      if (draft) expect((await call("node.add", {
        id: parent, text: "Draft", tags: [T.expense], parent: null,
        props: [{ field: F.amount, value: { t: "num", v: 1 } }, { field: F.status, value: { t: "str", v: "draft" } }],
      })).status).toBe("succeeded");
      const id = "note." + parent;
      const fields = [
        { field: F.expense, value: ref(parent) },
        { field: F.member, value: ref(alex.memberId) },
        { field: F.shareAmount, value: { t: "num", v: draft ? 123 : 0 } },
      ];
      expect((await call("node.add", { id, text: "Mine", parent: expenseId, props: draft ? [] : fields })).status).toBe("succeeded");
      const setProps = [{ field: "sys.f.type", value: ref(T.share) }, ...(draft ? fields : [])];
      await refused("node.update", { id, setProps }, id);
      expect((await get(id)).props["sys.f.type"]).toBeUndefined();
      const outline = `- Extra #kitty-share\n  - Parent expense:: [[${parent}|Dinner]]\n  - Share member:: [[m.alex|Alex]]\n  - Share amount:: 0`;
      expect(await call("node.addTree", { parent: expenseId, outline }))
        .toMatchObject({ status: "failed", details: { decidedBy: { plugin: "kitty" } } });
      expect((await call("node.update", { id, text: "Still mine" })).status).toBe("succeeded");
    });

    test("an edit cannot become a receipt item, even with both tags in one import", async () => {
      const { expenseId } = await add(2400);
      const changed = await call("ext.kitty.edit", { expenseId, patch: { origAmount: 2600 } });
      const { editId } = changed.output as { editId: string };
      await refused("node.update", { id: editId, setProps: [{ field: "sys.f.type", value: ref(T.item) }] }, editId);
      const outline = `- Audit #kitty-edit #kitty-item\n  - Parent expense:: [[${expenseId}|Dinner]]\n  - Edit kind:: edit\n  - Edited via:: person\n  - Edited at:: now\n  - Changes JSON:: []`;
      expect(await call("node.addTree", { parent: expenseId, outline }))
        .toMatchObject({ status: "failed", details: { decidedBy: { plugin: "kitty" } } });
      expect((await call("ext.kitty.revert", { expenseId, editId })).status).toBe("succeeded");
    });
  });
}
