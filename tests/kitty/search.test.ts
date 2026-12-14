import { describe, expect, test } from "bun:test";
import type { KittyExpense, KittyMember } from "../../extensions/kitty/kitty/schema.ts";
import {
  filterAndSortExpenses,
  filterChipLabel,
  groupExpensesByDay,
  parseSearchQuery,
  summarizeExpenses,
} from "../../extensions/kitty/kitty/search.ts";

const MEMBERS: readonly KittyMember[] = [
  { id: "m.me", name: "You", personId: null, payHandle: null },
  { id: "m.ana", name: "Ana", personId: null, payHandle: null },
  { id: "m.bo", name: "Bo", personId: null, payHandle: null },
  { id: "m.chi", name: "Chi", personId: null, payHandle: null },
];

const SEARCH_CTX = {
  members: MEMBERS,
  callerMemberId: "m.me",
  baseCurrency: "EUR",
  today: "2026-05-17",
};

const EXPENSES: readonly KittyExpense[] = [
  {
    id: "e1",
    groupId: "g1",
    description: "Dinner at Ramiro",
    date: "2026-05-14",
    amount: 15640,
    origAmount: 15640,
    origCurrency: "EUR",
    fxRate: 1,
    fxDate: "2026-05-14",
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
      { id: "s1", memberId: "m.me", weight: 1, exactAmount: null, amount: 3910 },
      { id: "s2", memberId: "m.ana", weight: 1, exactAmount: null, amount: 3910 },
      { id: "s3", memberId: "m.bo", weight: 1, exactAmount: null, amount: 3910 },
      { id: "s4", memberId: "m.chi", weight: 1, exactAmount: null, amount: 3910 },
    ],
    items: [],
    edits: [
      {
        id: "ed1",
        summary: "Amount updated",
        whoId: "m.ana",
        whoName: "Ana",
        when: "2026-05-14T21:52:00Z",
        via: "agent",
        changes: [{ field: "amount", old: 14840, new: 15640 }],
        prompt: "add tip",
        kind: "edit",
        revertsEditId: null,
      },
    ],
  },
  {
    id: "e2",
    groupId: "g1",
    description: "Groceries at Pingo Doce",
    date: "2026-05-16",
    amount: 4780,
    origAmount: 4780,
    origCurrency: "EUR",
    fxRate: 1,
    fxDate: "2026-05-16",
    fxSource: "same-currency",
    payerId: "m.me",
    category: "Groceries",
    via: "scan",
    kind: "expense",
    status: "confirmed",
    voided: false,
    receipt: "assets/pingo.png",
    createdById: "m.me",
    shares: [
      { id: "s5", memberId: "m.me", weight: 1, exactAmount: null, amount: 2390 },
      { id: "s6", memberId: "m.bo", weight: 1, exactAmount: null, amount: 2390 },
    ],
    items: [],
    edits: [],
  },
  {
    id: "e3",
    groupId: "g1",
    description: "Ginjinha round",
    date: "2026-05-16",
    amount: 600,
    origAmount: 600,
    origCurrency: "EUR",
    fxRate: 1,
    fxDate: "2026-05-16",
    fxSource: "same-currency",
    payerId: "m.bo",
    category: "Food",
    via: "chat",
    kind: "expense",
    status: "confirmed",
    voided: true,
    receipt: null,
    createdById: "m.bo",
    shares: [{ id: "s7", memberId: "m.bo", weight: 1, exactAmount: null, amount: 600 }],
    items: [],
    edits: [],
  },
];

describe("Kitty ledger search parser & filtering", () => {
  test("parses 'food over 20 Ana paid this week' into structured filter chips", () => {
    const chips = parseSearchQuery("food over 20 Ana paid this week", SEARCH_CTX);
    expect(chips).toContainEqual({ kind: "minAmount", minor: 2000 });
    expect(chips).toContainEqual({ kind: "payer", memberId: "m.ana" });
    expect(chips).toContainEqual({ kind: "category", category: "Food" });
    expect(chips).toContainEqual({ kind: "date", mode: "this-week" });

    const matched = filterAndSortExpenses(EXPENSES, chips, { key: "date", dir: -1 }, MEMBERS, SEARCH_CTX.today);
    expect(matched.map((e) => e.id)).toEqual(["e1"]);
  });

  test("parses range, source, edited, voided, and leftover text", () => {
    const chips = parseSearchQuery("between 10 and 60 receipts yesterday pingo", SEARCH_CTX);
    expect(chips).toContainEqual({ kind: "minAmount", minor: 1000 });
    expect(chips).toContainEqual({ kind: "maxAmount", minor: 6000 });
    expect(chips).toContainEqual({ kind: "source", via: "scan" });
    expect(chips).toContainEqual({ kind: "date", mode: "yesterday", iso: "2026-05-16" });
    expect(chips).toContainEqual({ kind: "text", query: "pingo" });

    const matched = filterAndSortExpenses(EXPENSES, chips, { key: "date", dir: -1 }, MEMBERS, SEARCH_CTX.today);
    expect(matched.map((e) => e.id)).toEqual(["e2"]);
  });

  test("filters by edited, voided, and involves me", () => {
    const edited = filterAndSortExpenses(
      EXPENSES,
      parseSearchQuery("edited", SEARCH_CTX),
      { key: "date", dir: -1 },
      MEMBERS,
      SEARCH_CTX.today,
    );
    expect(edited.map((e) => e.id)).toEqual(["e1"]);

    const voided = filterAndSortExpenses(
      EXPENSES,
      parseSearchQuery("voided", SEARCH_CTX),
      { key: "date", dir: -1 },
      MEMBERS,
      SEARCH_CTX.today,
    );
    expect(voided.map((e) => e.id)).toEqual(["e3"]);

    const mine = filterAndSortExpenses(
      EXPENSES,
      parseSearchQuery("involves me", SEARCH_CTX),
      { key: "amount", dir: -1 },
      MEMBERS,
      SEARCH_CTX.today,
    );
    expect(mine.map((e) => e.id)).toEqual(["e1", "e2"]);
  });

  test("groups by day with non-voided subtotals and summarizes count, total, and your share", () => {
    const sorted = filterAndSortExpenses(EXPENSES, [], { key: "date", dir: -1 }, MEMBERS, SEARCH_CTX.today);
    const groups = groupExpensesByDay(sorted);
    expect(groups.map((g) => [g.day, g.spendingTotal])).toEqual([
      ["2026-05-16", 4780], // excludes voided €6.00 Ginjinha round
      ["2026-05-14", 15640],
    ]);

    const summary = summarizeExpenses(sorted, "m.me");
    expect(summary).toEqual({
      count: 3,
      voidedCount: 1,
      transferCount: 0,
      totalSpending: 20420,
      yourShare: 6300,
    });
  });

  test("formats min/max amount filter chip labels using currency decimals (JPY 0dp, EUR 2dp, KWD 3dp)", () => {
    expect(filterChipLabel({ kind: "minAmount", minor: 2000 }, MEMBERS, "m.me", "EUR")).toBe("Over €20");
    expect(filterChipLabel({ kind: "minAmount", minor: 2050 }, MEMBERS, "m.me", "EUR")).toBe("Over €20.50");
    expect(filterChipLabel({ kind: "minAmount", minor: 1500 }, MEMBERS, "m.me", "JPY")).toBe("Over ¥1500");
    expect(filterChipLabel({ kind: "maxAmount", minor: 1250 }, MEMBERS, "m.me", "KWD")).toBe("Under KWD 1.250");
  });
});
