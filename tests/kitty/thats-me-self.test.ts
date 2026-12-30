import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { parseAiDraftReply } from "../../extensions/kitty/kitty/ai.ts";
import { KITTY_FIELDS, type KittyMember } from "../../extensions/kitty/kitty/model.ts";
import { parseExpenseRules } from "../../extensions/kitty/kitty/parser.ts";
import { mentionsUnresolvedSelf, parseSearchQuery } from "../../extensions/kitty/kitty/search.ts";
import { ANA_LOGIN, openKittyStore, type KittyTestStore } from "./kb-harness.ts";

const F = KITTY_FIELDS;
const WHO_PAID_MSG = "Who paid? Name them, or tap which one is you first.";
const UNKNOWN_SELF_MSG = "Kitty does not know which member is you yet.";

const MEMBERS: readonly KittyMember[] = [
  { id: "m.alex", name: "Alex", personId: null, payHandle: null },
  { id: "m.sam", name: "Sam", personId: null, payHandle: null },
];

describe("createdBy empty when unmatched & self-references without a member (real kb)", () => {
  let store: KittyTestStore;
  let localStore: KittyTestStore;

  beforeAll(async () => {
    [store, localStore] = await Promise.all([
      openKittyStore(),
      openKittyStore({ local: true }),
    ]);
  });

  afterAll(async () => {
    await Promise.all([store.stop(), localStore.stop()]);
  });

  test("add and settle without a matched member leave createdBy empty (both Tailscale and local kb)", async () => {
    for (const [label, s, who] of [
      ["tailscale", store, ANA_LOGIN],
      ["local", localStore, null],
    ] as const) {
      const added = await s.call(who, "ext.kitty.add", {
        groupId: "g.stuff",
        description: `Dinner ${label}`,
        origAmount: 2400,
        payerId: "m.sam",
        shares: [
          { memberId: "m.alex", weight: 1 },
          { memberId: "m.sam", weight: 1 },
        ],
      });
      expect(added.status).toBe("succeeded");
      const expId = (added.output as { expenseId: string }).expenseId;
      const expNode = ((await s.call(who, "node.get", { id: expId, depth: 0 })).output as { node: { props: Record<string, unknown[]> } }).node;
      expect(expNode.props[F.createdBy]).toBeUndefined();

      const settled = await s.call(who, "ext.kitty.settle", {
        groupId: "g.stuff",
        fromMemberId: "m.alex",
        toMemberId: "m.sam",
        amount: 1200,
      });
      expect(settled.status).toBe("succeeded");
      const txId = (settled.output as { expenseId: string }).expenseId;
      const txNode = ((await s.call(who, "node.get", { id: txId, depth: 0 })).output as { node: { props: Record<string, unknown[]> } }).node;
      expect(txNode.props[F.createdBy]).toBeUndefined();
    }
  });

  test("unlinked person: named payer drafts; 'I paid' and unnamed payer ask with no draft, also after a vague clarification", async () => {
    // 1. Named payer works as now
    const named = await store.call(ANA_LOGIN, "ext.kitty.draft", {
      groupId: "g.stuff",
      text: "Alex paid 30 for lunch",
    });
    expect(named.status).toBe("succeeded");
    expect((named.output as { kind: string; draft?: { payerId: string } }).kind).toBe("draft");
    expect((named.output as { draft?: { payerId: string } }).draft?.payerId).toBe("m.alex");

    // 2. "I paid 12 for dinner" and "12 for dinner" ask without guessing a payer
    for (const text of ["I paid 12 for dinner", "12 for dinner"]) {
      const res = await store.call(ANA_LOGIN, "ext.kitty.draft", { groupId: "g.stuff", text });
      expect(res.status).toBe("succeeded");
      const out = res.output as { kind: string; question?: string; partialDraft?: unknown };
      expect(out.kind).toBe("question");
      expect(out.question).toBe(WHO_PAID_MSG);
      expect(out.partialDraft).toBeNull();

      // Clarification that still names nobody -> same sentence, no draft
      const followUp = await store.call(ANA_LOGIN, "ext.kitty.draft", {
        groupId: "g.stuff",
        text,
        clarification: "still me",
      });
      expect(followUp.status).toBe("succeeded");
      const fOut = followUp.output as { kind: string; question?: string; partialDraft?: unknown };
      expect(fOut.kind).toBe("question");
      expect(fOut.question).toBe(WHO_PAID_MSG);
      expect(fOut.partialDraft).toBeNull();
    }

    // Clarification that DOES name a payer -> drafts with that payer
    const clarified = await store.call(ANA_LOGIN, "ext.kitty.draft", {
      groupId: "g.stuff",
      text: "I paid 12 for dinner",
      clarification: "Sam",
    });
    expect(clarified.status).toBe("succeeded");
    expect((clarified.output as { kind: string; draft?: { payerId: string } }).kind).toBe("draft");
    expect((clarified.output as { draft?: { payerId: string } }).draft?.payerId).toBe("m.sam");
  });

  test("unlinked person: AI reply with payer 'me' or missing payer asks with no draft; shares never guess a member", () => {
    for (const payer of ["me", ""]) {
      const parsed = parseAiDraftReply(
        JSON.stringify({ description: "Dinner", amount: 12, currency: "EUR", payer, shares: [] }),
        {
          groupId: "g.stuff",
          members: MEMBERS,
          baseCurrency: "EUR",
          callerMemberId: null,
          today: "2026-12-30",
          via: "chat",
          receiptAsset: null,
          rememberedRates: {},
          allowQuestion: true,
        },
      );
      expect(parsed.draft).toBeNull();
      expect(parsed.question).toBe(WHO_PAID_MSG);
    }

    // Shares with "split with me" (parser and AI) must not guess a member
    const splitRules = parseExpenseRules("Alex paid 20 for lunch split with me", {
      groupId: "g.stuff",
      members: MEMBERS,
      baseCurrency: "EUR",
      callerMemberId: null,
      today: "2026-12-30",
    });
    expect(splitRules.draft).toBeNull();
    expect(splitRules.question).toContain("which one is you");

    const splitAi = parseAiDraftReply(
      JSON.stringify({
        description: "Lunch",
        amount: 20,
        currency: "EUR",
        payer: "Alex",
        shares: [{ member: "Alex", weight: 1 }, { member: "me", weight: 1 }],
      }),
      {
        groupId: "g.stuff",
        members: MEMBERS,
        baseCurrency: "EUR",
        callerMemberId: null,
        today: "2026-12-30",
        via: "chat",
        receiptAsset: null,
        rememberedRates: {},
        allowQuestion: true,
      },
    );
    expect(splitAi.draft).toBeNull();
    expect(splitAi.question).toContain(UNKNOWN_SELF_MSG);
  });

  test("unlinked person: 'Involves me' and 'What is my share?' say Kitty does not know which member is you yet", async () => {
    // Search: "Involves me" does not match m.alex and flags unresolved self
    const chips = parseSearchQuery("involves me", {
      members: MEMBERS,
      callerMemberId: null,
      baseCurrency: "EUR",
      today: "2026-12-30",
    });
    expect(chips).toEqual([]);
    expect(mentionsUnresolvedSelf("involves me", null)).toBe(true);
    expect(mentionsUnresolvedSelf("involves me", "m.alex")).toBe(false);

    // Ask: "What is my share?" (scoped to an expense AND unscoped) never says "You are not in this split."
    const added = await store.call(ANA_LOGIN, "ext.kitty.add", {
      groupId: "g.stuff",
      description: "Coffee",
      origAmount: 1000,
      payerId: "m.alex",
      shares: [
        { memberId: "m.alex", weight: 1 },
        { memberId: "m.sam", weight: 1 },
      ],
    });
    const expId = (added.output as { expenseId: string }).expenseId;

    const askScoped = await store.call(ANA_LOGIN, "ext.kitty.ask", {
      groupId: "g.stuff",
      expenseId: expId,
      question: "What is my share?",
    });
    expect(askScoped.status).toBe("succeeded");
    const scopedAns = (askScoped.output as { answer: string }).answer;
    expect(scopedAns).toContain(UNKNOWN_SELF_MSG);
    expect(scopedAns).not.toContain("You are not in this split.");

    const askGroup = await store.call(ANA_LOGIN, "ext.kitty.ask", {
      groupId: "g.stuff",
      question: "What is my share?",
    });
    expect(askGroup.status).toBe("succeeded");
    expect((askGroup.output as { answer: string }).answer).toContain(UNKNOWN_SELF_MSG);
  });
});
