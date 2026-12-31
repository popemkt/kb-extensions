import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import type { KbNode } from "kb-ext-sdk";
import { ANA_LOGIN, openKittyStore, type CallOptions } from "./kb-harness.ts";
import { KITTY_FIELDS as F, KITTY_TAGS as T, type KittyEditChange } from "../../extensions/kitty/kitty/model.ts";
import { decodeShare } from "../../extensions/kitty/kitty/ledger.ts";
import { computeBalances } from "../../extensions/kitty/kitty/money.ts";

const chi = { memberId: "m.chi", weight: 1 };
const sam = { memberId: "m.sam", weight: 1 };
const groupId = "g.stuff";

type ExpenseNode = { props: KbNode["props"]; children: KbNode[] };

function expenseState(node: ExpenseNode) {
  const split = node.children.filter((row) => row.props["sys.f.type"]?.some((tag) => tag.v === T.share))
    .map((row) => decodeShare(row)!);
  const amount = Number(node.props[F.amount]?.[0]?.v);
  const payer = String(node.props[F.payer]?.[0]?.v);
  return {
    amount, payer,
    currency: String(node.props[F.origCurrency]?.[0]?.v),
    rate: Number(node.props[F.fxRate]?.[0]?.v),
    original: Number(node.props[F.origAmount]?.[0]?.v),
    shares: split.map((row) => [row.memberId, row.amount, row.weight ?? 1] as const),
    balances: computeBalances(["m.alex", "m.sam", "m.chi"], [
      { amount, payerId: payer, shares: split, kind: "expense", status: "confirmed", voided: false },
    ]),
  };
}

async function openLedger(backend: "jsonl" | "sqlite", trash: boolean) {
  const store = await openKittyStore({ backend });
  const ok = async (action: string, input: Record<string, unknown>, options?: CallOptions) => {
    const receipt = await store.call(ANA_LOGIN, action, input, options);
    expect(receipt.status, receipt.message).toBe("succeeded");
    return receipt.output;
  };
  const field = "sys.f.trash.enabled";
  await ok("node.update", {
    id: "sys.extension.core", unsetProps: [{ field }], setProps: [{ field, value: { t: "bool", v: trash } }],
  });
  await ok("node.add", { id: chi.memberId, parent: null, text: "Chi", tags: [T.member] });
  await ok("node.update", { id: groupId, setProps: [{ field: F.members, value: { t: "ref", v: chi.memberId } }] });

  async function add(origAmount: number, weight: number) {
    const { expenseId } = await ok("ext.kitty.add", {
      groupId, origAmount, payerId: "m.alex", description: "Lunch", shares: [{ ...sam, weight }, chi],
    }) as { expenseId: string };
    const read = async () => {
      const { node } = await ok("node.get", { id: expenseId, depth: 1 }) as { node: ExpenseNode };
      return expenseState(node);
    };
    const edit = async (patch: Record<string, unknown>) =>
      (await ok("ext.kitty.edit", { expenseId, patch }) as { editId: string }).editId;
    const undo = async (editId: string) =>
      (await ok("ext.kitty.revert", { expenseId, editId }) as { editId: string }).editId;
    return { expenseId, read, edit, undo };
  }
  const recorded = async (id: string) => {
    const { node } = await ok("node.get", { id, depth: 0 }) as { node: KbNode };
    const changes = JSON.parse(String(node.props[F.editChanges]?.[0]?.v)) as KittyEditChange[];
    const snapshot = changes.find((change) => change.previousShares);
    return [snapshot?.previousShares, snapshot?.nextShares].map((rows) =>
      rows?.map((row) => [row.memberId, row.amount, row.weight ?? 1]));
  };
  return { ok, add, recorded, stop: store.stop };
}

for (const backend of ["jsonl", "sqlite"] as const) for (const trash of ["off", "on", "emptied"]) {
  describe(`${backend}, Trash ${trash}`, () => {
    let ledger: Awaited<ReturnType<typeof openLedger>>;
    beforeAll(async () => { ledger = await openLedger(backend, trash !== "off"); }, 30000);
    afterAll(async () => ledger?.stop());

    if (trash !== "emptied") {
      test("a personal note before the shares does not change their restored order", async () => {
        const { expenseId, read, edit, undo } = await ledger.add(705, 1);
        await ledger.ok("node.add", { parent: expenseId, position: 0, text: "Keep the receipt" });
        const before = await read();
        await undo(await edit({ shares: [sam] }));
        expect(await read()).toEqual(before);
      });

      test("a later split and a later replacement of the same amount survive Revert", async () => {
        const { read, edit, undo } = await ledger.add(705, 1);
        const amount = await edit({ amount: 800 });
        await edit({ shares: [chi, { ...sam, weight: 2 }] });
        await undo(amount);
        expect((await read()).shares).toEqual([["m.chi", 235, 1], ["m.sam", 470, 2]]);
        const replaced = await edit({ amount: 900 });
        await edit({ amount: 1000 });
        const later = await read();
        await undo(replaced);
        expect(await read()).toEqual(later);
      });
    }

    for (const [amount, weight, samOwes, chiOwes] of [[705, 1, 353, 352], [1001, 2, 668, 333]] as const) {
      const expected = [["m.sam", samOwes, weight], ["m.chi", chiOwes, 1]];
      test(`${amount} cents, repeated Undo restores each member's order, cents and weight`, async () => {
        const { read, edit, undo } = await ledger.add(amount, weight);
        expect((await read()).shares).toEqual(expected);
        for (let cycle = 1; cycle <= 3; cycle++) {
          const editId = await edit({ shares: [chi] });
          expect((await read()).shares).toEqual([["m.chi", amount, 1]]);
          if (trash === "emptied") {
            const { items } = await ledger.ok("trash.list", {}) as { items: { id: string }[] };
            expect(items).toHaveLength(1);
            const ids = items.map((item) => item.id);
            const { seen } = await ledger.ok("trash.list", { ids }) as { seen: unknown };
            await ledger.ok("node.purge", { ids }, { approved: true, seen });
          }
          await undo(editId);
          expect((await read()).shares, `${amount} cents after Undo ${cycle}`).toEqual(expected);
        }
      }, 30000);

      if (trash === "emptied") continue;

      test(`${amount} cents, Undo after a removal and Undo keeps Sam's remainder cent`, async () => {
        const { read, edit, undo } = await ledger.add(amount, weight);
        await undo(await edit({ shares: [chi] }));
        for (const patch of [{ amount: 800 }, { payerId: "m.sam" }, { origCurrency: "USD", origAmount: 1000, fxRate: 0.9 }]) {
          const id = await edit(patch);
          const after = await read();
          expect(await ledger.recorded(id)).toEqual([expected, after.shares]);
          const reverted = await undo(id);
          expect(await ledger.recorded(reverted)).toEqual([after.shares, expected]);
          expect(await read(), JSON.stringify(patch)).toMatchObject({ amount, payer: "m.alex", shares: expected });
        }
      });

      test(`${amount} cents, reverting an earlier split keeps the later total`, async () => {
        const { read, edit, undo } = await ledger.add(amount, weight);
        const removal = await edit({ shares: [chi] });
        await edit({ amount: 800 });
        await undo(removal);
        expect(await read()).toMatchObject({
          amount: 800, payer: "m.alex",
          shares: [["m.sam", weight === 1 ? 400 : 534, weight], ["m.chi", weight === 1 ? 400 : 266, 1]],
        });
      });
    }
  });
}

function randomEdit(state: ReturnType<typeof expenseState>, random: (limit: number) => number) {
  const rows = state.shares.map(([memberId, , weight]) => ({ memberId, weight }));
  switch (random(6)) {
    case 0: return { amount: state.amount + 1 + random(700) };
    case 1: return { payerId: state.payer === "m.alex" ? "m.sam" : "m.alex" };
    case 2: return state.currency === "EUR"
      ? { origCurrency: "USD", origAmount: 100 + random(2400), fxRate: 0.91 }
      : { origCurrency: "EUR", origAmount: 100 + random(2400) };
    case 3: return state.currency === "EUR"
      ? { origCurrency: "USD", fxRate: 0.85 }
      : { fxRate: state.rate + (random(10) + 1) / 100 };
    case 4: return { shares: rows.length === 2 ? [chi] : random(2) ? [sam, chi] : [chi, sam] };
    default: return { shares: rows.map((row, i) => i ? row : { ...row, weight: row.weight + 1 + random(3) }) };
  }
}

for (const trash of [false, true]) {
  test.concurrent(`generated split histories, Trash ${trash}`, async () => {
    let seed = trash ? 0x512172 : 0x8162c;
    const random = (limit: number) => {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
      return Math.floor((seed / 0x100000000) * limit);
    };
    const ledger = await openLedger("sqlite", trash);
    try {
      // 256 sequences across the two Trash settings, each drawn from a
      // growing history that starts with a removal and its Undo.
      for (let sample = 0; sample < 16; sample++) {
        const { read, edit, undo } = await ledger.add(101 + random(2900), 1 + random(3));
        const history = [await undo(await edit({ shares: [chi] }))];
        let state = await read();
        for (let step = 0; step < 8; step++) {
          const label = `sample ${sample}, step ${step}, seed ${seed}`;
          const next = await edit(randomEdit(state, random));
          const before = await read();
          expect(await ledger.recorded(next), label).toEqual([state.shares, before.shares]);
          const id = await edit(randomEdit(before, random));
          const reverted = await undo(id);
          expect(await read(), label).toEqual(before);

          // Revert a different, older edit after an intervening change.
          await undo(history.splice(random(history.length), 1)[0]!);
          history.push(next, reverted);
          state = await read();
          expect(state.shares.reduce((total, [, amount]) => total + amount, 0), label).toBe(state.amount);
        }
      }
    } finally {
      await ledger.stop();
    }
  }, 60000);
}
