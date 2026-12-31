import { expect, test } from "bun:test";
import { ANA_LOGIN, openKittyStore } from "./kb-harness.ts";
import { KITTY_FIELDS as F } from "../../extensions/kitty/kitty/model.ts";

test("with Trash on, an audited split can drop a share, but a raw move or delete cannot", async () => {
  const store = await openKittyStore();
  const call = (action: string, input: Record<string, unknown>) => store.call(ANA_LOGIN, action, input);
  try {
    expect((await call("node.update", {
      id: "sys.extension.core",
      unsetProps: [{ field: "sys.f.trash.enabled" }],
      setProps: [{ field: "sys.f.trash.enabled", value: { t: "bool", v: true } }],
    })).status).toBe("succeeded");
    const shares = [{ memberId: "m.alex", weight: 1 }, { memberId: "m.sam", weight: 1 }];
    const added = await call("ext.kitty.add", {
      groupId: "g.stuff", description: "Dinner", origAmount: 2400, payerId: "m.sam", shares,
    });
    expect(added.status).toBe("succeeded");
    const { expenseId, shareIds } = added.output as { expenseId: string; shareIds: [string, string] };
    const [alex, sam] = shareIds;
    expect((await call("node.update", { id: alex, parent: null })).message).toContain("detach");
    expect((await call("node.delete", { id: alex })).message).toContain("#kitty-edit");

    const edit = await call("ext.kitty.edit", { expenseId, patch: { shares: [shares[1]] } });
    expect(edit).toMatchObject({ status: "succeeded" });
    const { editId } = edit.output as { editId: string };
    const expense = await call("node.get", { id: expenseId, depth: 1 });
    const { children } = (expense.output as {
      node: { children: { id: string; props: Record<string, { v: number }[]> }[] };
    }).node;
    expect(children.map((row) => row.id).sort()).toEqual([sam, editId].sort());
    expect(children.find((row) => row.id === sam)?.props[F.shareAmount]?.[0]?.v).toBe(2400);
    expect(await call("node.restore", { id: alex })).toMatchObject({
      status: "failed", details: { decidedBy: { plugin: "kitty", rule: "kitty.ledger-integrity" } },
    });
  } finally {
    await store.stop();
  }
}, 30000);
