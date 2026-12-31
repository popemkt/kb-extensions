import { expect, test } from "bun:test";
import type { KbNode } from "kb-ext-sdk";
import { ANA_LOGIN, cli, openKittyStore, type CallOptions } from "./kb-harness.ts";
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
        if (trash) expect((await call("node.restore", { id })).status).toBe("succeeded");
        expect((await call("ext.kitty.edit", { expenseId, patch: { origAmount: 2400 } })).status).toBe("succeeded");
      }
    } finally {
      await store.stop();
    }
  }, 30000);

  for (const trash of [true, false]) test(`${backend}, Trash ${trash}: dropping a share keeps its history and undo`, async () => {
    const store = await openKittyStore({ backend });
    const call = (action: string, input: Record<string, unknown>, opts?: CallOptions) =>
      store.call(ANA_LOGIN, action, input, opts);
    const ok = async (action: string, input: Record<string, unknown>, opts?: CallOptions) => {
      const result = await call(action, input, opts);
      expect(result.status, result.message).toBe("succeeded");
      return result.output;
    };
    const get = async (id: string) => ((await ok("node.get", { id, depth: 0 })) as { node: KbNode }).node;
    const balances = () => ok("ext.kitty.ask", { groupId: "g.stuff", question: "Balances" });
    const sam = { memberId: "m.sam", weight: 1 };
    try {
      const field = "sys.f.trash.enabled";
      await ok("node.update", {
        id: "sys.extension.core", unsetProps: [{ field }], setProps: [{ field, value: { t: "bool", v: trash } }],
      });
      const { expenseId, shareIds: [id] } = await ok("ext.kitty.add", {
        groupId: "g.stuff", description: "Dinner", origAmount: 2400, payerId: sam.memberId,
        shares: [{ memberId: "m.alex", weight: 1 }, sam],
      }) as { expenseId: string; shareIds: [string] };
      const input = { id, unsetProps: [{ field: "sys.f.type", value: { t: "ref", v: T.share } }] };
      const script = { subject: id, grant: { reads: "subject", actions: ["node.update"] } };
      for (const attempt of [
        await call("node.update", input),
        await call("node.update", input, { script, approved: true }),
        await call("node.batch", { calls: [{ action: "node.update", input }] }),
        await cli(store, "action-invoke", JSON.stringify({ id: "node.update", input })),
      ]) expect(attempt.message).toContain("locked by kitty");

      // A child alone must keep a row out of a permanent delete.
      if (trash) {
        await ok("field.define", { id: "f.note", name: "Note" });
        await ok("node.update", { id, setProps: [{ field: "f.note", value: { t: "str", v: "Mine" } }] });
      }
      await ok("node.add", { id: "child", parent: id, text: "Also mine" });
      const before = await balances();
      const { editId } = await ok("ext.kitty.edit", { expenseId, patch: { shares: [sam] } }) as { editId: string };
      const changes = (await get(editId)).props[F.editChanges]?.[0]?.v;
      const dropped = await balances();
      if (trash) await ok("node.restore", { id });
      const restored = await get(id);
      expect(restored.props["sys.f.type"] ?? []).not.toContainEqual({ t: "ref", v: T.share });
      expect((await get("child")).text).toBe("Also mine");
      expect(await balances()).toEqual(dropped);
      if (trash) {
        expect(restored.props["f.note"]).toEqual([{ t: "str", v: "Mine" }]);
        await ok("node.delete", { id });
        await ok("node.add", { id: "other", parent: null, text: "Also in Trash" });
        await ok("node.delete", { id: "other" });
        const ids = [id, "other"];
        const { seen, items } = await ok("trash.list", { ids }) as { seen: unknown; items: { refused: string | null }[] };
        expect(items.map((row) => row.refused)).toEqual([null, null]);
        await ok("node.purge", { ids }, { seen, approved: true });
        expect(await ok("trash.list", {})).toMatchObject({ items: [] });
        expect(await balances()).toEqual(dropped);
      } else {
        const { node } = await ok("node.get", { id: expenseId, depth: 2 }) as { node: { children: KbNode[] } };
        expect(node.children).toContainEqual(expect.objectContaining({ id, children: [expect.objectContaining({ id: "child" })] }));
        for (const field of LEDGER_FIELDS.share) expect(restored.props[field]).toBeUndefined();
      }
      expect((await get(editId)).props[F.editChanges]?.[0]?.v).toBe(changes);
      expect(JSON.parse(String(changes))).toMatchObject([
        { field: "shares", previousShares: expect.arrayContaining([expect.objectContaining({ memberId: "m.alex", amount: 1200 })]) },
      ]);
      await ok("ext.kitty.revert", { expenseId, editId });
      expect(await balances()).toEqual(before);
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
        { id: expenseId, parent: null }, { id: shareIds[0], parent: null },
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
