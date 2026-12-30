import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { parseAiDraftReply } from "../../extensions/kitty/kitty/ai.ts";
import { KITTY_FIELDS, type KittyMember } from "../../extensions/kitty/kitty/model.ts";
import { parseExpenseRules } from "../../extensions/kitty/kitty/parser.ts";
import { mentionsUnresolvedSelf, parseSearchQuery } from "../../extensions/kitty/kitty/search.ts";
import { ANA_LOGIN, openKittyStore, type KittyTestStore } from "./kb-harness.ts";

const F = KITTY_FIELDS;
const WHO_MSG = "Kitty does not know which member is you yet. Tap your name, or write who paid.";

const MEMBERS: readonly KittyMember[] = [
  { id: "m.alex", name: "Alex", personId: null, payHandle: null },
  { id: "m.sam", name: "Sam", personId: null, payHandle: null },
];

describe("createdBy empty when unmatched & self-references without a member (real kb)", () => {
  let store: KittyTestStore;
  let localStore: KittyTestStore;
  let aiCalls = 0;
  let aiShares = ["Alex"];

  beforeAll(async () => {
    [store, localStore] = await Promise.all([
      openKittyStore({
        cannedAi: () => {
          aiCalls += 1;
          return JSON.stringify({
            description: "Dinner",
            amount: 12,
            currency: "EUR",
            payer: "Alex",
            shares: aiShares.map((member) => ({ member, weight: 1 })),
          });
        },
      }),
      openKittyStore({ local: true }),
    ]);
  });

  afterAll(async () => {
    await Promise.all([store?.stop(), localStore?.stop()]);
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

  test("unlinked person: canned AI is never called for self/unnamed/receipt drafts; named payer drafts; after claiming, self draft splits everybody", async () => {
    aiCalls = 0;

    // Unlinked: all four return kind "who" with one sentence, no draft, and ZERO AI calls
    for (const input of [
      { groupId: "g.stuff", text: "I paid 12 for dinner" },
      { groupId: "g.stuff", text: "12 for dinner" },
      { groupId: "g.stuff", text: "Sam paid 12 for dinner split with me" },
      { groupId: "g.stuff", text: "Sam paid 12 for dinner split with you" },
      { groupId: "g.stuff", receiptAsset: "assets/receipt.jpg", via: "scan" },
    ]) {
      const res = await store.call(ANA_LOGIN, "ext.kitty.draft", input);
      expect(res.status).toBe("succeeded");
      const out = res.output as { kind: string; message?: string; draft?: unknown; aiAvailable?: boolean };
      expect(out.aiAvailable).toBe(true);
      expect(out.kind).toBe("who");
      expect(out.message).toBe(WHO_MSG);
      expect(out.draft).toBeUndefined();
    }
    expect(aiCalls).toBe(0);

    // Named payer without self-words drafts Sam cleanly without calling AI
    const named = await store.call(ANA_LOGIN, "ext.kitty.draft", {
      groupId: "g.stuff",
      text: "Sam paid 12 for dinner",
    });
    expect(named.status).toBe("succeeded");
    const namedOut = named.output as { kind: string; draft?: { payerId: string; shares: { memberId: string }[] } };
    expect(namedOut.kind).toBe("draft");
    expect(namedOut.draft?.payerId).toBe("m.sam");
    expect(aiCalls).toBe(0);

    // After claiming m.alex, "I paid 12 for dinner" drafts with Alex as payer and split of everybody
    expect((await store.call(ANA_LOGIN, "ext.kitty.claim", { groupId: "g.stuff", memberId: "m.alex" })).status).toBe("succeeded");
    const afterClaim = await store.call(ANA_LOGIN, "ext.kitty.draft", {
      groupId: "g.stuff",
      text: "I paid 12 for dinner",
    });
    expect(afterClaim.status).toBe("succeeded");
    const claimedOut = afterClaim.output as { kind: string; draft?: { payerId: string; shares: { memberId: string }[] } };
    expect(claimedOut.kind).toBe("draft");
    expect(claimedOut.draft?.payerId).toBe("m.alex");
    expect(claimedOut.draft?.shares.map((s) => s.memberId)).toEqual(["m.alex", "m.sam"]);
    expect(aiCalls).toBe(0);

    // Unclaim for subsequent tests
    expect((await store.call(ANA_LOGIN, "ext.kitty.unclaim", { groupId: "g.stuff" })).status).toBe("succeeded");
  });

  test("unlinked person: a self-word in the answer to Kitty's question gives who, not a split without them", async () => {
    const previousDraft = parseExpenseRules("Sam paid 12 for dinner, split", {
      groupId: "g.stuff",
      members: MEMBERS,
      baseCurrency: "EUR",
      callerMemberId: null,
      today: "2026-12-30",
    }).draft;
    const answer = async (clarification: string) =>
      (await store.call(ANA_LOGIN, "ext.kitty.draft", { groupId: "g.stuff", text: "Sam paid 12 for dinner, split", clarification, previousDraft }))
        .output as { kind: string; draft?: { shares: { memberId: string }[] } };
    for (const said of ["me and Sam", "just me", "I paid", "you and Sam"]) expect((await answer(said)).kind).toBe("who");
    expect((await answer("Alex and Sam")).draft?.shares.map((s) => s.memberId)).toEqual(["m.alex", "m.sam"]);

    expect((await store.call(ANA_LOGIN, "ext.kitty.claim", { groupId: "g.stuff", memberId: "m.alex" })).status).toBe("succeeded");
    expect((await answer("me and Sam")).draft?.shares.map((s) => s.memberId)).toEqual(["m.alex", "m.sam"]);
    expect((await store.call(ANA_LOGIN, "ext.kitty.unclaim", { groupId: "g.stuff" })).status).toBe("succeeded");
  });

  test("unlinked person: an AI split that says 'me' gives who from the action", async () => {
    aiShares = ["me", "Sam"];
    const res = await store.call(ANA_LOGIN, "ext.kitty.draft", { groupId: "g.stuff", text: "Sam paid 12 for dinner, split" });
    aiShares = ["Alex"];
    expect((res.output as { kind: string; aiUsed: boolean })).toMatchObject({ kind: "who", aiUsed: true });
  });

  test("unlinked person: AI reply with payer 'me', empty payer, or 'me' in shares produces no draft and signals who", () => {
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
      expect((parsed as { needsWho?: boolean }).needsWho).toBe(true);
    }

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
    expect((splitAi as { needsWho?: boolean }).needsWho).toBe(true);
  });

  test("unlinked person: self questions, self edits, non-self 'you' questions, and search hint", async () => {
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

    aiCalls = 0;

    // Self ledger questions (scoped & unscoped) -> kind "who", same sentence, no AI call
    for (const q of [
      { groupId: "g.stuff", expenseId: expId, question: "What is my share?" },
      { groupId: "g.stuff", question: "What is my share?" },
      { groupId: "g.stuff", question: "How much do I owe?" },
    ]) {
      const res = await store.call(ANA_LOGIN, "ext.kitty.ask", q);
      expect(res.status).toBe("succeeded");
      const out = res.output as { kind?: string; answer: string };
      expect(out.kind).toBe("who");
      expect(out.answer).toBe(WHO_MSG);
    }

    // "you" does NOT count in askEffect: "Can you show the balances?" is a normal question
    const normalAsk = await store.call(ANA_LOGIN, "ext.kitty.ask", {
      groupId: "g.stuff",
      question: "Can you show the balances?",
    });
    expect(normalAsk.status).toBe("succeeded");
    expect((normalAsk.output as { queryKind: string }).queryKind).toBe("balances");

    // Edit instruction with self word ("I paid") -> kind "who", same sentence
    const selfEdit = await store.call(ANA_LOGIN, "ext.kitty.draft", {
      groupId: "g.stuff",
      expenseId: expId,
      text: "I paid",
    });
    expect(selfEdit.status).toBe("succeeded");
    expect((selfEdit.output as { kind: string; message?: string }).kind).toBe("who");
    expect((selfEdit.output as { message?: string }).message).toBe(WHO_MSG);

    // Edit instruction with "you" ("Can you make it 20") -> normal edit proposal
    const youEdit = await store.call(ANA_LOGIN, "ext.kitty.draft", {
      groupId: "g.stuff",
      expenseId: expId,
      text: "Can you make it 20",
    });
    expect(youEdit.status).toBe("succeeded");
    expect((youEdit.output as { kind: string }).kind).toBe("edit-proposal");
    expect(aiCalls).toBe(0);
  });
});
