import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { isDeepStrictEqual } from "node:util";
import type { KbNode } from "kb-ext-sdk";
import { ANA_LOGIN, openKittyStore, type CallOptions } from "./kb-harness.ts";
import { KITTY_FIELDS as F, KITTY_TAGS as T, type KittyEditChange } from "../../extensions/kitty/kitty/model.ts";
import { beforeEdit, decodeExpense, decodeShare, isExpenseEdit } from "../../extensions/kitty/kitty/ledger.ts";
import { computeBalances } from "../../extensions/kitty/kitty/money.ts";

const chi = { memberId: "m.chi", weight: 1 };
const sam = { memberId: "m.sam", weight: 1 };
const groupId = "g.stuff";
const olderVersions = ["57028ed9", "b0ceb680"] as const;

type ExpenseNode = { text: string; props: KbNode["props"]; children: KbNode[] };

function expenseState(node: ExpenseNode, voided = node.props[F.voided]) {
  const split = node.children.filter((row) => row.props["sys.f.type"]?.some((tag) => tag.v === T.share))
    .map((row) => decodeShare(row)!);
  const amount = Number(node.props[F.amount]?.[0]?.v);
  const payer = String(node.props[F.payer]?.[0]?.v);
  return {
    description: node.text,
    props: { ...node.props, [F.voided]: voided },
    amount, payer,
    currency: String(node.props[F.origCurrency]?.[0]?.v),
    rate: Number(node.props[F.fxRate]?.[0]?.v),
    original: Number(node.props[F.origAmount]?.[0]?.v),
    shares: split.map((row) => [row.memberId, row.amount, row.weight ?? 1] as const),
    balances: computeBalances(["m.alex", "m.sam", "m.chi"], [
      { amount, payerId: payer, shares: split, kind: "expense", status: "confirmed", voided: voided?.[0]?.v === true },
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

  async function add(origAmount: number, weight: number, currency?: { origCurrency: string; fxRate: number }) {
    const { expenseId } = await ok("ext.kitty.add", {
      groupId, origAmount, payerId: "m.alex", description: "Lunch", shares: [{ ...sam, weight }, chi], ...currency,
    }) as { expenseId: string };
    const get = async () =>
      (await ok("node.get", { id: expenseId, depth: 1 }) as { node: ExpenseNode }).node;
    const read = async () => expenseState(await get());
    const decode = (node: ExpenseNode) => decodeExpense(
      { ...node, id: expenseId, children: node.children.map((row) => row.id) }, groupId,
      (id) => node.children.find((row) => row.id === id), () => undefined,
    )!;
    const edit = async (patch: Record<string, unknown>) =>
      (await ok("ext.kitty.edit", { expenseId, patch }) as { editId: string }).editId;
    const undo = async (editId: string, latestEditId?: string) =>
      (await ok("ext.kitty.revert", { expenseId, editId, latestEditId }) as { editId: string }).editId;
    return { expenseId, get, read, decode, edit, undo };
  }
  const changesOf = async (id: string) => {
    const { node } = await ok("node.get", { id, depth: 0 }) as { node: KbNode };
    return JSON.parse(String(node.props[F.editChanges]?.[0]?.v)) as KittyEditChange[];
  };
  const recorded = async (id: string) => {
    const snapshot = (await changesOf(id)).find((change) => change.previousShares);
    return [snapshot?.previousShares, snapshot?.nextShares].map((rows) =>
      rows?.map((row) => [row.memberId, row.amount, row.weight ?? 1]));
  };
  async function seedHistory(write: () => Promise<void>) {
    await ok("extension.switch", { name: "kitty", on: false });
    try {
      await ok("lock.release", { holder: "kitty" }, { approved: true });
      await write();
    } finally {
      await ok("extension.switch", { name: "kitty", on: true });
      await ok("lock.adopt", { holder: "kitty" }, { approved: true });
    }
  }
  // Keep the exact fields these versions wrote, without relying on Git
  // history being available to a checkout of the test suite.
  async function olderRecords(version: typeof olderVersions[number], ids: string[]) {
    await seedHistory(async () => {
      for (const id of ids) {
        const rows = (await changesOf(id)).map(({ field, old, new: value, previousShares }) => ({
          field, old, new: value, ...(version === "b0ceb680" && field === "shares" ? { previousShares } : {}),
        }));
        await ok("node.update", {
          id, unsetProps: [{ field: F.editChanges }],
          setProps: [{ field: F.editChanges, value: { t: "str", v: JSON.stringify(rows) } }],
        });
      }
    });
  }
  return { ok, add, recorded, olderRecords, seedHistory, call: store.call, stop: store.stop };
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

      test("going back before a USD amount edit also restores the rate and the euro total", async () => {
        const { read, edit, undo } = await ledger.add(1000, 1, { origCurrency: "USD", fxRate: 0.8 });
        const before = await read();
        expect(before).toMatchObject({ amount: 800, shares: [["m.sam", 400, 1], ["m.chi", 400, 1]] });
        const change = await edit({ origAmount: 1200 });
        await edit({ fxRate: 0.9 });
        const later = await read();
        const back = await undo(change);
        expect(await read()).toEqual(before);
        await undo(back);
        expect(await read()).toEqual(later);
      });

      for (const version of [...olderVersions, "current"] as const) {
        test(`going back before Chi alone (${version}) also takes back Sam alone in one edit`, async () => {
          const { expenseId, read, edit, undo } = await ledger.add(705, 1);
          const before = await read();
          const change = await edit({ shares: [chi] });
          if (version !== "current") await ledger.olderRecords(version, [change]);
          await edit({ shares: [sam] });
          const later = await read();
          const back = await undo(change);
          expect(await read()).toEqual(before);
          const { node } = await ledger.ok("node.get", { id: expenseId, depth: 1 }) as { node: ExpenseNode };
          expect(node.children.filter((c) => c.props[F.editChanges])).toHaveLength(3);
          await undo(back);
          expect(await read()).toEqual(later);
        });
      }

      test("b0ceb680 could append Sam after Chi on Undo but still give Sam the extra cent", async () => {
        const { expenseId, read, edit, undo } = await ledger.add(705, 1);
        const { node } = await ledger.ok("node.get", { id: expenseId, depth: 1 }) as { node: ExpenseNode };
        await ledger.seedHistory(async () => {
          await ledger.ok("node.update", { id: node.children[1]!.id, position: 0 });
        });
        const before = await read();
        expect(before.shares).toEqual([["m.chi", 352, 1], ["m.sam", 353, 1]]);
        const change = await edit({ shares: [chi] });
        await ledger.olderRecords("b0ceb680", [change]);
        await edit({ amount: 800 });
        await undo(change);
        expect(await read()).toEqual(before);
      });

      test("going back includes later splits and replacements of the same amount", async () => {
        const { read, edit, undo } = await ledger.add(705, 1);
        const before = await read();
        const amount = await edit({ amount: 800 });
        await edit({ shares: [chi, { ...sam, weight: 2 }] });
        const id = await undo(amount);
        const { node } = await ledger.ok("node.get", { id, depth: 0 }) as { node: KbNode };
        expect(node.text).toContain("€8.00 → €7.05");
        expect(node.text).not.toContain("origAmount");
        expect(await read()).toEqual(before);
        const replaced = await edit({ amount: 900 });
        await edit({ amount: 1000 });
        await undo(replaced);
        expect(await read()).toEqual(before);
      });

      test("Undo and confirmed returns won't silently take back an unseen edit", async () => {
        const { expenseId, read, edit } = await ledger.add(705, 1);
        const first = await edit({ amount: 800 });
        const second = await edit({ shares: [chi] });
        await edit({ amount: 1234 });
        const before = await read();
        for (const editId of [first, second]) {
          expect(await ledger.call(ANA_LOGIN, "ext.kitty.revert", { expenseId, editId, latestEditId: second }))
            .toMatchObject({ status: "failed", code: "conflict" });
        }
        expect(await read()).toEqual(before);
      });

      test("57028ed9's Undo of a void stays visible without taking the amount's Undo button", async () => {
        const { expenseId, get, decode, edit, undo } = await ledger.add(705, 1);
        const amount = await edit({ amount: 800 });
        const voided = await ledger.ok("ext.kitty.void", { expenseId }) as { editId: string };
        const restored = await ledger.ok("ext.kitty.restore", { expenseId }) as { editId: string };
        // The old toast called revert. Its only change was voided: true → false.
        await ledger.seedHistory(async () => {
          await ledger.ok("node.update", {
            id: restored.editId, unsetProps: [{ field: F.editKind }],
            setProps: [
              { field: F.editKind, value: { t: "str", v: "revert" } },
              { field: F.editPrompt, value: { t: "str", v: "Reverted: Voided" } },
              { field: F.revertsEdit, value: { t: "ref", v: voided.editId } },
            ],
          });
        });
        const node = await get();
        const expense = decode(node);
        expect(expense.edits.map((e) => e.kind)).toEqual(["revert", "void", "edit"]);
        expect(expense.edits.filter(isExpenseEdit).map((e) => e.id)).toEqual([amount]);
        expect(isExpenseEdit({ ...expense.edits[0]!, changes: [] })).toBe(false);
        expect(beforeEdit(expense, amount)).toMatchObject({ later: 0, latestEditId: amount });
        expect((await ledger.call(ANA_LOGIN, "ext.kitty.revert", { expenseId, editId: restored.editId })).status)
          .toBe("failed");
        expect(await get()).toEqual(node);
        await undo(amount, amount);
        const after = await get();
        expect(after.props[F.amount]?.[0]?.v).toBe(705);
        expect(after.props[F.voided]?.[0]?.v).toBe(false);
      });

      test("going back across cancelling changes reports no change and writes no record", async () => {
        const { expenseId, get, decode, edit, undo } = await ledger.add(705, 1);
        const editId = await edit({ amount: 800, shares: [chi] });
        const latestEditId = await undo(editId);
        const before = await get();
        expect(beforeEdit(decode(before), editId)?.unchanged).toBe(true);
        expect(await ledger.call(ANA_LOGIN, "ext.kitty.revert", { expenseId, editId, latestEditId }))
          .toMatchObject({ status: "failed", code: "conflict", message: expect.stringContaining("already") });
        expect(await get()).toEqual(before);
      });

      test("void, restore and claims stay separate from expense edits", async () => {
        const { expenseId, read, edit, undo } = await ledger.add(705, 1);
        const first = await edit({ amount: 800 });
        await ledger.ok("ext.kitty.claim", { groupId, memberId: "m.alex" });
        const voided = await ledger.ok("ext.kitty.void", { expenseId }) as { editId: string };
        const back = await undo(first);
        expect((await read()).props[F.voided]?.[0]?.v).toBe(true);
        expect((await read()).amount).toBe(705);
        const restored = await ledger.ok("ext.kitty.restore", { expenseId }) as { editId: string };
        await undo(back);
        for (const { editId } of [voided, restored]) {
          expect((await ledger.call(ANA_LOGIN, "ext.kitty.revert", { expenseId, editId })).status).toBe("failed");
        }
        expect((await read()).props[F.voided]?.[0]?.v).toBe(false);
        expect((await read()).amount).toBe(800);
        expect(await ledger.ok("ext.kitty.unclaim", { groupId })).toMatchObject({ memberIds: ["m.alex"] });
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

      test(`${amount} cents, going back before a split also restores the earlier total`, async () => {
        const { read, edit, undo } = await ledger.add(amount, weight);
        const before = await read();
        const removal = await edit({ shares: [chi] });
        await edit({ amount: 800 });
        await undo(removal);
        expect(await read()).toEqual(before);
      });
    }
  });
}

function randomEdit(state: ReturnType<typeof expenseState>, random: (limit: number) => number) {
  const rows = state.shares.map(([memberId, , weight]) => ({ memberId, weight }));
  switch (random(8)) {
    case 0: return { amount: state.amount + 1 + random(700) };
    case 1: return { payerId: state.payer === "m.alex" ? "m.sam" : "m.alex" };
    case 2: return state.currency === "EUR"
      ? { origCurrency: "USD", origAmount: 100 + random(2400), fxRate: 0.91 }
      : { origCurrency: "EUR", origAmount: 100 + random(2400) };
    case 3: return state.currency === "EUR"
      ? { origCurrency: "USD", fxRate: 0.85 }
      : { fxRate: state.rate + (random(10) + 1) / 100 };
    case 4: return { shares: rows.length === 2 ? [chi] : random(2) ? [sam, chi] : [chi, sam] };
    case 5: return { origAmount: state.original + random(300) + 1 };
    case 6: return {
      description: state.description + "!", date: `2026-05-1${random(10)}`, category: random(2) ? "Food" : "Stay",
    };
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
        const { expenseId, get, edit, undo } = await ledger.add(101 + random(2900), 1 + random(3));
        const history: { id: string; before: ExpenseNode }[] = [];
        let node = await get();
        const remember = async (action: Promise<string>) => {
          history.push({ id: await action, before: node });
          node = await get();
        };
        const goBack = async (index: number, label: string) => {
          const { id, before } = history[index]!;
          const latestEditId = history.at(-1)!.id;
          // Take values and order from the actual past state but keep the
          // current void status when computing the expected balances.
          const expected = expenseState(before, node.props[F.voided]);
          if (isDeepStrictEqual(expenseState(node), expected)) {
            expect(await ledger.call(ANA_LOGIN, "ext.kitty.revert", { expenseId, editId: id, latestEditId }), label)
              .toMatchObject({ status: "failed", code: "conflict" });
            expect(await get(), label).toEqual(node);
            return;
          }
          await remember(undo(id, latestEditId));
          expect(expenseState(node), label).toEqual(expected);
        };
        const version = olderVersions[sample];
        if (version) await remember(edit({ origCurrency: "USD", origAmount: 1000, fxRate: 0.85 }));
        await remember(edit({ shares: [chi] }));
        if (version) {
          await ledger.olderRecords(version, history.map(({ id }) => id));
          await remember(edit({ shares: [sam] }));
          await goBack(1, `${version} removal`);
        }
        await goBack(0, version ?? "first removal");
        for (let step = 0; step < 8; step++) {
          const label = `sample ${sample}, step ${step}, seed ${seed}`;
          const patch = randomEdit(expenseState(node), random);
          await remember(edit(patch));
          if (!("description" in patch)) {
            const { id, before } = history.at(-1)!;
            expect(await ledger.recorded(id), label).toEqual([expenseState(before).shares, expenseState(node).shares]);
          }
          await remember(edit(randomEdit(expenseState(node), random)));
          if (random(2)) {
            const voided = node.props[F.voided]?.[0]?.v === true;
            await ledger.ok(voided ? "ext.kitty.restore" : "ext.kitty.void", { expenseId });
            node = await get();
            expect(node.props[F.voided]?.[0]?.v).toBe(!voided);
          }
          const latest = history.length - 1;
          await goBack(step % 2 === 0 ? latest : random(latest), label);
        }
      }
    } finally {
      await ledger.stop();
    }
  }, 60000);
}
