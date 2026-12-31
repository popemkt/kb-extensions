import { describe, expect, test } from "bun:test";
import {
  buildAddExpenseBatch,
  buildEditExpenseBatch,
  formatShareText,
  normalizeEditPatch,
} from "../../extensions/kitty/kitty/ledger.ts";
import {
  computeBalances,
  computeEqualShares,
  computeSettleUpPlan,
  computeWeightedShares,
  convertMinorUnits,
  formatMinor,
  parseMinorUnitText,
  parseMoneyInput,
  toMinorUnits,
} from "../../extensions/kitty/kitty/money.ts";

describe("Kitty money & split math", () => {
  test("converts major units to integer minor units across currency decimals", () => {
    expect(toMinorUnits(156.4, "EUR")).toBe(15640);
    expect(toMinorUnits(19.99, "USD")).toBe(1999);
    expect(toMinorUnits(1200, "JPY")).toBe(1200);
    expect(toMinorUnits(1.234, "KWD")).toBe(1234);
  });

  test("converts foreign minor units using FX rate", () => {
    // $60.00 at 0.92 EUR/USD = €55.20
    expect(convertMinorUnits(6000, "USD", "EUR", 0.92)).toBe(5520);
    // ¥1000 at 0.0062 EUR/JPY = €6.20
    expect(convertMinorUnits(1000, "JPY", "EUR", 0.0062)).toBe(620);
    // Same currency at rate 1 is identity
    expect(convertMinorUnits(2760, "EUR", "EUR", 1)).toBe(2760);
  });

  test("formats minor units cleanly in plain, signed, and pocket-ledger bracket modes", () => {
    expect(formatMinor(2760, "EUR")).toBe("€27.60");
    expect(formatMinor(-4250, "EUR", { brackets: true })).toBe("(€42.50)");
    expect(formatMinor(4250, "EUR", { brackets: true })).toBe("€42.50");
    expect(formatMinor(4250, "EUR", { signed: true })).toBe("+€42.50");
    expect(formatMinor(-4250, "EUR", { signed: true })).toBe("−€42.50");
    expect(formatMinor(0, "EUR", { brackets: true })).toBe("€0.00");
  });

  test("equal split puts leftover cents on the payer and sums exactly to total", () => {
    // €10.00 split 3 ways with Bo as payer -> 333, 334, 333
    const shares = computeEqualShares(1000, ["ana", "bo", "chi"], "bo");
    expect(shares).toEqual([
      { memberId: "ana", weight: 1, amount: 333 },
      { memberId: "bo", weight: 1, amount: 334 },
      { memberId: "chi", weight: 1, amount: 333 },
    ]);
    expect(shares.reduce((s, x) => s + x.amount, 0)).toBe(1000);
  });

  test("equal split puts leftover cents on first participant when payer is not in split", () => {
    // €10.00 paid by Me, split between Ana, Bo, Chi -> 334, 333, 333
    const shares = computeEqualShares(1000, ["ana", "bo", "chi"], "me");
    expect(shares.map((s) => s.amount)).toEqual([334, 333, 333]);
    expect(shares.reduce((s, x) => s + x.amount, 0)).toBe(1000);
  });

  test("weighted shares (2:1 and 60/40) sum exactly with integer minor units", () => {
    const twoToOne = computeWeightedShares(
      1000,
      [
        { memberId: "ana", weight: 2 },
        { memberId: "bo", weight: 1 },
      ],
      "bo",
    );
    // floor(666.66)=666, floor(333.33)=333, remainder=1 -> goes to payer (bo)
    expect(twoToOne).toEqual([
      { memberId: "ana", weight: 2, amount: 666 },
      { memberId: "bo", weight: 1, amount: 334 },
    ]);
    expect(twoToOne.reduce((s, x) => s + x.amount, 0)).toBe(1000);

    const sixtyForty = computeWeightedShares(
      15640,
      [
        { memberId: "ana", weight: 60 },
        { memberId: "bo", weight: 40 },
      ],
      "ana",
    );
    expect(sixtyForty.reduce((s, x) => s + x.amount, 0)).toBe(15640);
    expect(sixtyForty[0]?.amount).toBe(9384);
    expect(sixtyForty[1]?.amount).toBe(6256);
  });

  test("rejects negative amounts, empty participants, and duplicate members", () => {
    expect(() => computeEqualShares(-100, ["ana"], "ana")).toThrow();
    expect(() => computeEqualShares(100.5, ["ana"], "ana")).toThrow();
    expect(() => computeEqualShares(100, [], "ana")).toThrow();
    expect(() =>
      computeWeightedShares(
        100,
        [
          { memberId: "ana", weight: 1 },
          { memberId: "ana", weight: 1 },
        ],
        "ana",
      ),
    ).toThrow();
  });

  test("computes balances from current confirmed expenses, ignoring voided and drafts", () => {
    const expenses = [
      {
        amount: 4000,
        payerId: "ana",
        kind: "expense" as const,
        status: "confirmed" as const,
        voided: false,
        shares: [
          { id: "s1", memberId: "ana", weight: 1, exactAmount: null, amount: 2000 },
          { id: "s2", memberId: "bo", weight: 1, exactAmount: null, amount: 2000 },
        ],
      },
      // Voided expense must be ignored
      {
        amount: 10000,
        payerId: "bo",
        kind: "expense" as const,
        status: "confirmed" as const,
        voided: true,
        shares: [
          { id: "s3", memberId: "ana", weight: 1, exactAmount: null, amount: 5000 },
          { id: "s4", memberId: "bo", weight: 1, exactAmount: null, amount: 5000 },
        ],
      },
      // Draft expense must be ignored
      {
        amount: 6000,
        payerId: "chi",
        kind: "expense" as const,
        status: "draft" as const,
        voided: false,
        shares: [{ id: "s5", memberId: "ana", weight: 1, exactAmount: null, amount: 6000 }],
      },
      // Partial settle-up transfer: Bo pays Ana €10.00
      {
        amount: 1000,
        payerId: "bo",
        kind: "transfer" as const,
        status: "confirmed" as const,
        voided: false,
        shares: [{ id: "s6", memberId: "ana", weight: 1, exactAmount: null, amount: 1000 }],
      },
    ];

    const balances = computeBalances(["ana", "bo", "chi"], expenses);
    expect(balances).toEqual([
      { memberId: "ana", paid: 4000, share: 2000, net: 1000 },
      { memberId: "bo", paid: 0, share: 2000, net: -1000 },
      { memberId: "chi", paid: 0, share: 0, net: 0 },
    ]);
  });

  test("minimal-transfers settle-up finds exact fewest transfers via zero-sum subset partitioning", () => {
    // Two independent zero-sum pairs: (+30, -30) and (+20, -20) -> 2 transfers, never 3!
    const plan = computeSettleUpPlan([
      { memberId: "a", net: 3000 },
      { memberId: "b", net: 2000 },
      { memberId: "c", net: -3000 },
      { memberId: "d", net: -2000 },
    ]);
    expect(plan).toHaveLength(2);
    expect(plan.reduce((acc, t) => acc + t.amount, 0)).toBe(5000);

    // Tricky case where greedy largest-first could take 3 transfers if pairs weren't separated:
    // +50, +30, -40, -40 -> greedy: -40->+50 (40), -40->+30 (30), -10->+10 (10) = 3 transfers (optimal is 3 here)
    // vs +50, +20, -50, -20 -> 2 transfers!
    const pairs = computeSettleUpPlan([
      { memberId: "p1", net: 5000 },
      { memberId: "p2", net: 2000 },
      { memberId: "p3", net: -5000 },
      { memberId: "p4", net: -2000 },
    ]);
    expect(pairs).toHaveLength(2);

    // Verify applying transfers squares everyone to 0
    const net = new Map([
      ["p1", 5000],
      ["p2", 2000],
      ["p3", -5000],
      ["p4", -2000],
    ]);
    for (const t of pairs) {
      net.set(t.fromMemberId, (net.get(t.fromMemberId) ?? 0) + t.amount);
      net.set(t.toMemberId, (net.get(t.toMemberId) ?? 0) - t.amount);
    }
    expect([...net.values()]).toEqual([0, 0, 0, 0]);
  });

  test("settle-up returns empty plan when everyone is square", () => {
    expect(
      computeSettleUpPlan([
        { memberId: "ana", net: 0 },
        { memberId: "bo", net: 0 },
      ]),
    ).toEqual([]);
  });

  test("formats human-readable #kitty-share text and keeps it synced across add and edit", () => {
    expect(
      formatShareText({ memberName: "Ana", amount: 12000, currency: "EUR", weight: 1, weighted: false }),
    ).toBe("Ana · €120.00");
    expect(
      formatShareText({ memberName: "Ana", amount: 18000, currency: "EUR", weight: 2, weighted: true }),
    ).toBe("Ana · 2 shares · €180.00");
    expect(
      formatShareText({ memberName: "Ben", amount: 9000, currency: "EUR", weight: 1, weighted: true }),
    ).toBe("Ben · 1 share · €90.00");

    const members = [
      { id: "m.ana", name: "Ana", personId: null, payHandle: null },
      { id: "m.ben", name: "Ben", personId: null, payHandle: null },
    ];

    const addBatch = buildAddExpenseBatch({
      groupId: "g.1",
      expenseId: "e.1",
      description: "Dinner",
      date: "2026-05-16",
      amount: 27000,
      origAmount: 27000,
      origCurrency: "EUR",
      baseCurrency: "EUR",
      fxRate: 1,
      fxDate: "2026-05-16",
      fxSource: "same-currency",
      payerId: "m.ana",
      category: "Food",
      via: "chat",
      kind: "expense",
      createdById: "m.ana",
      receiptAsset: null,
      members,
      shares: [
        { memberId: "m.ana", weight: 2, amount: 18000 },
        { memberId: "m.ben", weight: 1, amount: 9000 },
      ],
    });
    const addShareTexts = addBatch.calls
      .filter((c) => c.action === "node.add" && (c.input["tags"] as string[] | undefined)?.includes("kitty.tag.share"))
      .map((c) => c.input["text"]);
    expect(addShareTexts).toEqual(["Ana · 2 shares · €180.00", "Ben · 1 share · €90.00"]);

    const editBatch = buildEditExpenseBatch({
      keepAsNotes: new Set(),
      expense: {
        id: "e.1",
        groupId: "g.1",
        description: "Dinner",
        date: "2026-05-16",
        amount: 27000,
        origAmount: 27000,
        origCurrency: "EUR",
        fxRate: 1,
        fxDate: "2026-05-16",
        fxSource: "same-currency",
        payerId: "m.ana",
        category: "Food",
        via: "chat",
        kind: "expense",
        status: "confirmed",
        voided: false,
        receipt: null,
        createdById: "m.ana",
        shares: [
          { id: "s.1", memberId: "m.ana", weight: 2, exactAmount: null, amount: 18000 },
          { id: "s.2", memberId: "m.ben", weight: 1, exactAmount: null, amount: 9000 },
        ],
        items: [],
        edits: [],
      },
      patch: {
        amount: 24000,
        shares: [
          { memberId: "m.ana", weight: 1 },
          { memberId: "m.ben", weight: 1 },
        ],
      },
      kind: "edit",
      via: "person",
      whoId: "m.ana",
      whoName: "Ana",
      when: "2026-05-16T12:00:00Z",
      prompt: null,
      members,
      baseCurrency: "EUR",
    });
    expect(editBatch).not.toBeNull();
    const editShareTexts = editBatch!.calls
      .filter((c) => c.action === "node.update" && (c.input["id"] === "s.1" || c.input["id"] === "s.2"))
      .map((c) => c.input["text"]);
    expect(editShareTexts).toEqual(["Ana · €120.00", "Ben · €120.00"]);
  });

  test("parseMoneyInput handles comma/dot locales and rejects excess decimals or negatives", () => {
    expect(parseMoneyInput("12.34", "EUR")).toEqual({ ok: true, minor: 1234 });
    expect(parseMoneyInput("12,34", "EUR")).toEqual({ ok: true, minor: 1234 });
    expect(parseMoneyInput("1,234.56", "USD")).toEqual({ ok: true, minor: 123456 });
    expect(parseMoneyInput("1.234,56", "EUR")).toEqual({ ok: true, minor: 123456 });
    expect(parseMoneyInput("€360", "EUR")).toEqual({ ok: true, minor: 36000 });
    expect(parseMoneyInput("1200", "JPY")).toEqual({ ok: true, minor: 1200 });
    expect(parseMoneyInput("1.234", "KWD")).toEqual({ ok: true, minor: 1234 });

    // Reject excess fractional digits instead of silently rounding
    expect(parseMoneyInput("12.345", "EUR").ok).toBe(false);
    expect(parseMoneyInput("12.5", "JPY").ok).toBe(false);
    // Reject negative and zero (unless allowZero)
    expect(parseMoneyInput("-10", "EUR").ok).toBe(false);
    expect(parseMoneyInput("0", "EUR").ok).toBe(false);
    expect(parseMoneyInput("0", "EUR", { allowZero: true })).toEqual({ ok: true, minor: 0 });
  });

  test("parseMinorUnitText stays currency/scale-neutral in integer minor units", () => {
    expect(parseMinorUnitText("36000")).toEqual({ ok: true, minor: 36000 });
    expect(parseMinorUnitText("0")).toEqual({ ok: true, minor: 0 });
    expect(parseMinorUnitText("360.00").ok).toBe(false);
    expect(parseMinorUnitText("-100").ok).toBe(false);
  });

  test("settle-up avoids Int32 overflow above 2^31 minor units and rejects non-zero-sum balances", () => {
    // 3,000,000,000 minor units (€30,000,000.00) exceeds Int32 max (2,147,483,647)
    const bigPlan = computeSettleUpPlan([
      { memberId: "a", net: 3_000_000_000 },
      { memberId: "b", net: -3_000_000_000 },
      { memberId: "c", net: 2_500_000_000 },
      { memberId: "d", net: -2_500_000_000 },
    ]);
    expect(bigPlan).toHaveLength(2);
    expect(bigPlan.reduce((s, t) => s + t.amount, 0)).toBe(5_500_000_000);

    expect(() =>
      computeSettleUpPlan([
        { memberId: "a", net: 1000 },
        { memberId: "b", net: -900 },
      ]),
    ).toThrow(RangeError);
  });

  test("normalizeEditPatch validates group membership and keeps FX provenance consistent", () => {
    const members = [
      { id: "m.ana", name: "Ana", personId: null, payHandle: null },
      { id: "m.ben", name: "Ben", personId: null, payHandle: null },
    ];
    const eurExpense = {
      id: "e.eur",
      groupId: "g.1",
      description: "Dinner",
      date: "2026-05-16",
      amount: 4000,
      origAmount: 4000,
      origCurrency: "EUR",
      fxRate: 1,
      fxDate: "2026-05-16",
      fxSource: "same-currency" as const,
      payerId: "m.ana",
      category: "Food" as const,
      via: "chat" as const,
      kind: "expense" as const,
      status: "confirmed" as const,
      voided: false,
      receipt: null,
      createdById: "m.ana",
      shares: [
        { id: "s.1", memberId: "m.ana", weight: 1, exactAmount: null, amount: 2000 },
        { id: "s.2", memberId: "m.ben", weight: 1, exactAmount: null, amount: 2000 },
      ],
      items: [],
      edits: [],
    };
    const usdExpense = {
      ...eurExpense,
      id: "e.usd",
      amount: 9200,
      origAmount: 10000,
      origCurrency: "USD",
      fxRate: 0.92,
      fxDate: "2026-05-15",
      fxSource: "frankfurter" as const,
    };

    // SF-5: reject non-member payer or share member
    const badPayer = normalizeEditPatch({
      expense: eurExpense,
      rawPatch: { payerId: "m.stranger" },
      members,
      baseCurrency: "EUR",
      groupId: "g.1",
    });
    expect(badPayer.ok).toBe(false);

    const badShare = normalizeEditPatch({
      expense: eurExpense,
      rawPatch: { shares: [{ memberId: "m.ana" }, { memberId: "m.stranger" }] },
      members,
      baseCurrency: "EUR",
      groupId: "g.1",
    });
    expect(badShare.ok).toBe(false);

    // SF-6: editing same-currency amount syncs origAmount
    const sameCurAmt = normalizeEditPatch({
      expense: eurExpense,
      rawPatch: { amount: 5200 },
      members,
      baseCurrency: "EUR",
      groupId: "g.1",
    });
    expect(sameCurAmt).toEqual({ ok: true, patch: { amount: 5200, origAmount: 5200 } });

    // SF-6: switching foreign expense back to base currency resets FX provenance
    const backToBase = normalizeEditPatch({
      expense: usdExpense,
      rawPatch: { origCurrency: "EUR" },
      members,
      baseCurrency: "EUR",
      groupId: "g.1",
    });
    expect(backToBase.ok).toBe(true);
    if (backToBase.ok) {
      expect(backToBase.patch.origCurrency).toBe("EUR");
      expect(backToBase.patch.fxRate).toBe(1);
      expect(backToBase.patch.fxSource).toBe("same-currency");
      expect(backToBase.patch.origAmount).toBe(9200);
      expect(backToBase.patch.amount).toBe(9200);
    }

    // SF-6: switching to foreign currency without fxRate is rejected
    const missingFx = normalizeEditPatch({
      expense: eurExpense,
      rawPatch: { origCurrency: "USD" },
      members,
      baseCurrency: "EUR",
      groupId: "g.1",
    });
    expect(missingFx.ok).toBe(false);

    // SF-6: editing fxRate on foreign expense recomputes base amount & marks manual
    const updatedFx = normalizeEditPatch({
      expense: usdExpense,
      rawPatch: { fxRate: 0.95 },
      members,
      baseCurrency: "EUR",
      groupId: "g.1",
    });
    expect(updatedFx.ok).toBe(true);
    if (updatedFx.ok) {
      expect(updatedFx.patch.amount).toBe(9500);
      expect(updatedFx.patch.fxRate).toBe(0.95);
      expect(updatedFx.patch.fxSource).toBe("manual");
    }

    // SF-6: editing base amount on foreign expense updates effective fxRate & marks manual
    const updatedBaseAmt = normalizeEditPatch({
      expense: usdExpense,
      rawPatch: { amount: 9400 },
      members,
      baseCurrency: "EUR",
      groupId: "g.1",
    });
    expect(updatedBaseAmt.ok).toBe(true);
    if (updatedBaseAmt.ok) {
      expect(updatedBaseAmt.patch.amount).toBe(9400);
      expect(updatedBaseAmt.patch.fxRate).toBe(0.94);
      expect(updatedBaseAmt.patch.fxSource).toBe("manual");
    }
  });
});
