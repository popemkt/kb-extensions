import { expect, test } from "bun:test";
import type { KbNode } from "kb-ext-sdk";
import { ANA_LOGIN, openKittyStore, type CallOptions } from "./kb-harness.ts";
import { KITTY_FIELDS as F, KITTY_TAGS as T } from "../../extensions/kitty/kitty/model.ts";

const chi = { memberId: "m.chi", weight: 1 };
const groupId = "g.stuff";

for (const backend of ["jsonl", "sqlite"] as const) for (const trash of ["off", "on", "emptied"]) {
  for (const [origAmount, weight, samOwes, chiOwes] of [[705, 1, 353, 352], [1001, 2, 668, 333]] as const) {
    test(`${backend}, Trash ${trash}: ${origAmount} cents, repeated Undo restores each member's cents and weight`, async () => {
      const store = await openKittyStore({ backend });
      const ok = async (action: string, input: Record<string, unknown>, options?: CallOptions) => {
        const receipt = await store.call(ANA_LOGIN, action, input, options);
        expect(receipt.status, receipt.message).toBe("succeeded");
        return receipt.output;
      };
      const split = async (id: string) => {
        const { node } = await ok("node.get", { id, depth: 1 }) as { node: { children: KbNode[] } };
        return node.children.filter((row) => row.props["sys.f.type"]?.some((tag) => tag.v === T.share))
          .map(({ props }) => [props[F.member]?.[0]?.v, props[F.shareAmount]?.[0]?.v, props[F.weight]?.[0]?.v])
          .sort();
      };
      try {
        const field = "sys.f.trash.enabled";
        await ok("node.update", {
          id: "sys.extension.core", unsetProps: [{ field }], setProps: [{ field, value: { t: "bool", v: trash !== "off" } }],
        });
        await ok("node.add", { id: chi.memberId, parent: null, text: "Chi", tags: [T.member] });
        await ok("node.update", { id: groupId, setProps: [{ field: F.members, value: { t: "ref", v: chi.memberId } }] });

        // The payer is outside the split. Removing Sam and adding him back
        // puts Chi first in the outline, but cannot move Sam's remainder cent.
        const { expenseId } = await ok("ext.kitty.add", {
          groupId, origAmount, payerId: "m.alex", description: "Lunch", shares: [{ memberId: "m.sam", weight }, chi],
        }) as { expenseId: string };
        const expected = [["m.chi", chiOwes, 1], ["m.sam", samOwes, weight]];
        expect(await split(expenseId)).toEqual(expected);
        for (let cycle = 1; cycle <= 3; cycle++) {
          const { editId } = await ok("ext.kitty.edit", { expenseId, patch: { shares: [chi] } }) as { editId: string };
          expect(await split(expenseId)).toEqual([["m.chi", origAmount, 1]]);
          if (trash === "emptied") {
            const { items } = await ok("trash.list", {}) as { items: { id: string }[] };
            expect(items).toHaveLength(1);
            const ids = items.map((item) => item.id);
            const { seen } = await ok("trash.list", { ids }) as { seen: unknown };
            await ok("node.purge", { ids }, { approved: true, seen });
          }
          await ok("ext.kitty.revert", { expenseId, editId });
          expect(await split(expenseId), `${origAmount} cents after Undo ${cycle}`).toEqual(expected);
        }
      } finally {
        await store.stop();
      }
    }, 30000);
  }
}
