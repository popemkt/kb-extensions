import { describe, expect, test } from "bun:test";
import {
  computeBalances,
  computeEqualShares,
  computeSettleUpPlan,
  computeWeightedShares,
  convertMinorUnits,
  formatMinor,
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
});
