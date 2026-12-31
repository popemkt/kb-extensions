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

    for (const link of ["a draft", "nothing"]) test(`a share naming ${link} needs its real expense`, async () => {
      const duplicate = link === "a draft";
      const { expenseId, shareIds } = await add(duplicate ? 2400 : 1);
      // An earlier Kitty let a note join a split as a second, zero share for Alex.
      const id = duplicate ? "extra" : shareIds[0];
      const draft = "other." + id;
      expect((await call("node.add", {
        id: draft, text: "Draft", parent: null, tags: [T.expense],
        props: [{ field: F.amount, value: { t: "num", v: 1 } }, { field: F.status, value: { t: "str", v: "draft" } }],
      })).status).toBe("succeeded");
      expect((await call("extension.switch", { name: "kitty", on: false })).status).toBe("succeeded");
      try {
        if (duplicate) {
          expect((await call("node.add", {
            id, text: "Extra", parent: expenseId, tags: [T.share], props: [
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
      expect(repair.status).toBe("succeeded");
      expect((await get(id)).props[F.expense]).toEqual([ref(expenseId)]);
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
