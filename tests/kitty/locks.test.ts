import { expect, test } from "bun:test";
import { ANA_LOGIN, openKittyStore } from "./kb-harness.ts";
import { KITTY_FIELDS as F, KITTY_TAGS as T, LEDGER_FIELDS } from "../../extensions/kitty/kitty/model.ts";
import { locks } from "../../extensions/kitty/kitty.manifest.json";

test("Kitty declares exactly the audited values", () => {
  for (const kind of ["expense", "share", "edit"] as const) {
    expect(locks.tags[T[kind]].fields).toEqual(LEDGER_FIELDS[kind].filter((field) => field !== F.receipt && field !== F.via));
  }
});

for (const backend of ["jsonl", "sqlite"] as const) {
  test(`${backend}: only Kitty can remove a share and undo cannot silently rejoin the split`, async () => {
    const store = await openKittyStore({ backend });
    const call = (action: string, input: Record<string, unknown>) => store.call(ANA_LOGIN, action, input);
    try {
      const sam = { memberId: "m.sam", weight: 1 };
      for (const trash of [true, false]) {
        const field = "sys.f.trash.enabled";
        expect((await call("node.update", {
          id: "sys.extension.core", unsetProps: [{ field }], setProps: [{ field, value: { t: "bool", v: trash } }],
        })).status).toBe("succeeded");
        const added = await call("ext.kitty.add", {
          groupId: "g.stuff", description: "Dinner", origAmount: 1, payerId: "m.sam",
          shares: [{ memberId: "m.alex", weight: 1 }, sam],
        });
        const { expenseId, shareIds: [id] } = added.output as { expenseId: string; shareIds: [string] };
        expect((await call("node.delete", { id })).message).toContain("locked by kitty");
        expect((await call("ext.kitty.edit", { expenseId, patch: { shares: [sam] } })).status).toBe("succeeded");
        if (trash) expect((await call("node.restore", { id })).message).toContain("#kitty-edit");
        expect((await call("ext.kitty.edit", { expenseId, patch: { origAmount: 2400 } })).status).toBe("succeeded");
      }
    } finally {
      await store.stop();
    }
  }, 30000);

  test(`${backend}: the ledger stays protected when Kitty stops`, async () => {
    const store = await openKittyStore({ backend });
    const call = (action: string, input: Record<string, unknown>) => store.call(ANA_LOGIN, action, input);
    const set = (id: string, field: string, v: number | string) => ({
      id, unsetProps: [{ field }], setProps: [{ field, value: { t: typeof v === "number" ? "num" : "str", v } }],
    });
    try {
      const added = await call("ext.kitty.add", {
        groupId: "g.stuff", description: "Dinner", origAmount: 2400, payerId: "m.sam",
        shares: [{ memberId: "m.alex", weight: 1 }],
      });
      const { expenseId, shareIds } = added.output as { expenseId: string; shareIds: [string] };
      const edited = await call("ext.kitty.edit", { expenseId, patch: { origAmount: 2600, category: "Food" } });
      const { editId } = edited.output as { editId: string };
      expect((await call("node.update", set(expenseId, F.receipt, "photo"))).status).toBe("succeeded");
      expect((await call("node.update", set(expenseId, F.via, "agent"))).status).toBe("succeeded");
      const tag = (id: string, v: string) => call("node.update", {
        id, setProps: [{ field: "sys.f.type", value: { t: "ref", v } }],
      });
      expect((await tag(editId, T.item)).message).toContain("locked by kitty");
      expect((await call("node.add", {
        id: "candidate", text: "My note", parent: expenseId,
        props: [{ field: F.expense, value: { t: "ref", v: expenseId } }, { field: F.shareAmount, value: { t: "num", v: 0 } }],
      })).status).toBe("succeeded");
      expect((await tag("candidate", T.share)).message).toContain("locked by kitty");
      expect((await call("node.update", { id: "candidate", text: "Still mine" })).status).toBe("succeeded");
      expect((await call("node.add", {
        id: "item", text: "Pasta", parent: expenseId, tags: [T.item],
      })).status).toBe("succeeded");
      expect((await call("node.update", set("item", F.itemAmount, 2600))).status).toBe("succeeded");
      expect((await call("extension.switch", { name: "kitty", on: false })).status).toBe("succeeded");
      expect((await call("ext.kitty.whoami", { groupId: "g.stuff" })).status).toBe("failed");
      for (const input of [
        set(expenseId, F.amount, 5555), { id: editId, text: "Rewritten" }, set(shareIds[0], F.shareAmount, -1),
      ]) {
        const get = () => call("node.get", { id: input.id, depth: 0 });
        const before = await get();
        expect(await call("node.update", input)).toMatchObject({
          status: "failed", details: { holder: "sys.extension.kitty" },
        });
        expect((await get()).output).toEqual(before.output);
      }
      expect((await call("node.add", { id: "mine", text: "My note", parent: editId })).status).toBe("succeeded");
      expect((await call("node.update", { id: "m.alex", text: "Alexandra" })).status).toBe("succeeded");
    } finally {
      await store.stop();
    }
  }, 30000);
}
