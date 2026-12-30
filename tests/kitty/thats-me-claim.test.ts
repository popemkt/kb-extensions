import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { KITTY_REFUSAL_PREFIX } from "../../extensions/kitty/kitty/guard.ts";
import { matchMemberForPerson } from "../../extensions/kitty/kitty/identity.ts";
import { KITTY_FIELDS, KITTY_TAGS } from "../../extensions/kitty/kitty/model.ts";
import {
  ANA_ID,
  ANA_LOGIN,
  BO_ID,
  BO_LOGIN,
  openKittyStore,
  type KittyTestStore,
} from "./kb-harness.ts";

const F = KITTY_FIELDS;
const T = KITTY_TAGS;

describe("Kitty claim, unclaim, concurrency, and guard rules (real kb)", () => {
  let store: KittyTestStore;

  beforeAll(async () => {
    store = await openKittyStore();
  });

  afterAll(async () => {
    await store.stop();
  });

  test("claim, idempotent re-claim, occupied target, duplicate existing & Someone new, and concurrent race", async () => {
    // Ana claims Alex
    const c1 = await store.call(ANA_LOGIN, "ext.kitty.claim", { groupId: "g.stuff", memberId: "m.alex" });
    expect(c1.status).toBe("succeeded");

    // Re-claiming own member answers success without error
    const cSame = await store.call(ANA_LOGIN, "ext.kitty.claim", { groupId: "g.stuff", memberId: "m.alex" });
    expect(cSame.status).toBe("succeeded");

    // Claiming a member not in group fails not_found
    const missing = await store.call(ANA_LOGIN, "ext.kitty.claim", { groupId: "g.stuff", memberId: "m.none" });
    expect(missing.status).toBe("failed");
    expect(missing.code).toBe("not_found");

    // Occupied target: rejected by claim itself as conflict naming Ana (not a guard forbidden error)
    const c2 = await store.call(BO_LOGIN, "ext.kitty.claim", { groupId: "g.stuff", memberId: "m.alex" });
    expect(c2.status).toBe("failed");
    expect(c2.code).toBe("conflict");
    expect(c2.message).toContain(ANA_LOGIN);
    expect(c2.message).not.toContain(KITTY_REFUSAL_PREFIX);

    // Ana cannot claim a second existing member in the same group
    const twice = await store.call(ANA_LOGIN, "ext.kitty.claim", { groupId: "g.stuff", memberId: "m.sam" });
    expect(twice.status).toBe("failed");
    expect(twice.code).toBe("conflict");

    // Ana cannot use "Someone new" (memberId omitted) when she already has a member in the group
    const someoneNew = await store.call(ANA_LOGIN, "ext.kitty.claim", { groupId: "g.stuff" });
    expect(someoneNew.status).toBe("failed");
    expect(someoneNew.code).toBe("conflict");
    expect(someoneNew.message).toContain("Alex");

    // Unclaim takes only the group and removes Ana's link (returning memberIds for page Undo)
    const u1 = await store.call(ANA_LOGIN, "ext.kitty.unclaim", { groupId: "g.stuff" });
    expect(u1.status).toBe("succeeded");
    expect((u1.output as { memberIds: string[] }).memberIds).toEqual(["m.alex"]);

    // Both tap Alex at once -> one wins, the other sees who it is now
    const [rA, rB] = await Promise.all([
      store.call(ANA_LOGIN, "ext.kitty.claim", { groupId: "g.stuff", memberId: "m.alex" }),
      store.call(BO_LOGIN, "ext.kitty.claim", { groupId: "g.stuff", memberId: "m.alex" }),
    ]);
    const winners = [rA, rB].filter((r) => r.status === "succeeded");
    const losers = [rA, rB].filter((r) => r.status === "failed");
    expect(winners).toHaveLength(1);
    expect(losers).toHaveLength(1);
    const winnerLogin = rA.status === "succeeded" ? ANA_LOGIN : BO_LOGIN;
    expect(losers[0]!.message).toContain(winnerLogin);

    // Clean up winner
    expect((await store.call(winnerLogin, "ext.kitty.unclaim", { groupId: "g.stuff" })).status).toBe("succeeded");
  });

  test("Someone new, then Not me: you are nobody again, though the member has your kb name", async () => {
    const claimed = await store.call(ANA_LOGIN, "ext.kitty.claim", { groupId: "g.stuff" });
    const { memberId, memberName } = claimed.output as { memberId: string; memberName: string };
    expect(memberName).toBe("Ana Silva");
    expect((await store.call(ANA_LOGIN, "ext.kitty.unclaim", { groupId: "g.stuff" })).status).toBe("succeeded");

    const who = await store.call(ANA_LOGIN, "ext.kitty.whoami", { groupId: "g.stuff" });
    expect((who.output as { member: unknown }).member).toBeNull();
    const draft = await store.call(ANA_LOGIN, "ext.kitty.draft", { groupId: "g.stuff", text: "I paid 12 for dinner" });
    expect((draft.output as { kind: string }).kind).toBe("who");

    expect((await store.call(ANA_LOGIN, "node.delete", { id: memberId })).status).toBe("succeeded");
  });

  test("agent caller is refused on claim and unclaim", async () => {
    for (const action of ["ext.kitty.claim", "ext.kitty.unclaim"]) {
      const viaHttp = await store.call(ANA_LOGIN, action, { groupId: "g.stuff", memberId: "m.alex" }, { asPage: false });
      expect(viaHttp.status).toBe("failed");
      expect(viaHttp.code).toBe("forbidden");

      const viaRelay = await store.call(ANA_LOGIN, action, { groupId: "g.stuff", memberId: "m.alex" }, { caller: "program" });
      expect(viaRelay.status).toBe("failed");
      expect(viaRelay.code).toBe("forbidden");
    }
  });

  test("direct edit putting Ana's id on a free member by another person, valid script, or agent is refused by Kitty; same for an existing link", async () => {
    const validScript = { subject: "m.sam", grant: { reads: "subject", actions: ["node.update"] } };

    // Prove the script grant itself is valid: an ordinary scripted update on m.sam succeeds
    const benign = await store.call(ANA_LOGIN, "node.update", { id: "m.sam", text: "Sammy" }, { script: validScript, approved: true });
    expect(benign.status).toBe("succeeded");
    expect((await store.call(ANA_LOGIN, "node.update", { id: "m.sam", text: "Sam" }, { script: validScript, approved: true })).status).toBe("succeeded");

    // Free member m.sam: Bo, script (with valid grant), and agent try to write Ana's id -> refused by Kitty
    const setAna = { id: "m.sam", setProps: [{ field: F.personId, value: { t: "str", v: ANA_ID } }] };
    for (const res of [
      await store.call(BO_LOGIN, "node.update", setAna),
      await store.call(ANA_LOGIN, "node.update", setAna, { script: validScript, approved: true }),
      await store.call(ANA_LOGIN, "node.update", setAna, { caller: "program" }),
      await store.call(ANA_LOGIN, "node.update", setAna, { asPage: false }),
    ]) {
      expect(res.status).toBe("failed");
      expect(res.message).toContain(KITTY_REFUSAL_PREFIX);
    }

    // Existing link: Ana claims m.sam, then Bo, valid script, and agent try to overwrite or clear it -> refused by Kitty
    expect((await store.call(ANA_LOGIN, "ext.kitty.claim", { groupId: "g.stuff", memberId: "m.sam" })).status).toBe("succeeded");

    const setBo = { id: "m.sam", unsetProps: [{ field: F.personId }], setProps: [{ field: F.personId, value: { t: "str", v: BO_ID } }] };
    const clear = { id: "m.sam", unsetProps: [{ field: F.personId }] };
    for (const payload of [setBo, clear]) {
      for (const res of [
        await store.call(BO_LOGIN, "node.update", payload),
        await store.call(ANA_LOGIN, "node.update", payload, { script: validScript, approved: true }),
        await store.call(ANA_LOGIN, "node.update", payload, { caller: "program" }),
      ]) {
        expect(res.status).toBe("failed");
        expect(res.message).toContain(KITTY_REFUSAL_PREFIX);
      }
    }

    expect((await store.call(ANA_LOGIN, "ext.kitty.unclaim", { groupId: "g.stuff" })).status).toBe("succeeded");
  });

  test("untag, edit, retag is refused on the link change", async () => {
    expect((await store.call(ANA_LOGIN, "ext.kitty.claim", { groupId: "g.stuff", memberId: "m.alex" })).status).toBe("succeeded");

    // Bo removes #kitty-member tag from m.alex
    const untag = await store.call(BO_LOGIN, "node.update", {
      id: "m.alex",
      unsetProps: [{ field: "sys.f.type", value: { t: "ref", v: T.member } }],
    });
    expect(untag.status).toBe("succeeded");

    // Bo tries to edit kitty.f.personId while untagged -> MUST BE REFUSED
    const editWhileUntagged = await store.call(BO_LOGIN, "node.update", {
      id: "m.alex",
      unsetProps: [{ field: F.personId }],
      setProps: [{ field: F.personId, value: { t: "str", v: BO_ID } }],
    });
    expect(editWhileUntagged.status).toBe("failed");

    // Retag m.alex and restore clean state
    await store.call(BO_LOGIN, "node.update", {
      id: "m.alex",
      setProps: [{ field: "sys.f.type", value: { t: "ref", v: T.member } }],
    });
    expect((await store.call(ANA_LOGIN, "ext.kitty.unclaim", { groupId: "g.stuff" })).status).toBe("succeeded");
  });

  test("node.add with someone else's id is refused, including under the id of a deleted member", async () => {
    const forgedNew = await store.call(BO_LOGIN, "node.add", {
      id: "m.forged",
      text: "Forged",
      parent: null,
      tags: [T.member],
      props: [{ field: F.personId, value: { t: "str", v: ANA_ID } }],
    });
    expect(forgedNew.status).toBe("failed");

    // Only a real node.putBack may bring a link back, not another call that carries its input
    const props = { [F.personId]: [{ t: "str", v: ANA_ID }] };
    const input = { id: "m.forged", text: "Forged", parent: null, props: [{ field: F.personId, value: { t: "str", v: ANA_ID } }], nodes: [{ id: "m.forged", props }] };
    expect((await store.call(BO_LOGIN, "node.batch", { calls: [{ action: "node.add", input }] })).status).toBe("failed");

    expect((await store.call(ANA_LOGIN, "node.add", { id: "m.temp", text: "Temp", parent: null, tags: [T.member] })).status).toBe("succeeded");
    expect((await store.call(ANA_LOGIN, "node.update", { id: "m.temp", setProps: [{ field: F.personId, value: { t: "str", v: ANA_ID } }] })).status).toBe("succeeded");
    expect((await store.call(BO_LOGIN, "node.delete", { id: "m.temp" })).status).toBe("succeeded");

    const readdForged = await store.call(BO_LOGIN, "node.add", {
      id: "m.temp",
      text: "Temp",
      parent: null,
      tags: [T.member],
      props: [{ field: F.personId, value: { t: "str", v: ANA_ID } }],
    });
    expect(readdForged.status).toBe("failed");
  });

  test("double link in a group: reader picks first in member order and Not me (unclaim) removes all of caller's links", async () => {
    expect((await store.call(ANA_LOGIN, "ext.kitty.claim", { groupId: "g.stuff", memberId: "m.alex" })).status).toBe("succeeded");
    expect((await store.call(ANA_LOGIN, "node.add", { id: "m.extra", text: "Extra", parent: null, tags: [T.member] })).status).toBe("succeeded");
    expect(
      (await store.call(ANA_LOGIN, "node.add", {
        id: "g.other",
        text: "Other",
        parent: null,
        tags: [T.group],
        props: [{ field: F.members, value: { t: "ref", v: "m.extra" } }],
      })).status,
    ).toBe("succeeded");
    expect((await store.call(ANA_LOGIN, "ext.kitty.claim", { groupId: "g.other", memberId: "m.extra" })).status).toBe("succeeded");
    expect(
      (await store.call(BO_LOGIN, "node.update", {
        id: "g.stuff",
        setProps: [{ field: F.members, value: { t: "ref", v: "m.extra" } }],
      })).status,
    ).toBe("succeeded");

    const who = await store.call(ANA_LOGIN, "ext.kitty.whoami", { groupId: "g.stuff" });
    expect(who.status).toBe("succeeded");
    expect((who.output as { member: { id: string } | null }).member?.id).toBe("m.alex");

    const unclaim = await store.call(ANA_LOGIN, "ext.kitty.unclaim", { groupId: "g.stuff" });
    expect(unclaim.status).toBe("succeeded");
    expect((unclaim.output as { memberIds: string[] }).memberIds).toEqual(["m.alex", "m.extra"]);

    const whoAfter = await store.call(ANA_LOGIN, "ext.kitty.whoami", { groupId: "g.stuff" });
    expect((whoAfter.output as { member: unknown }).member).toBeNull();
  });
});

test("a local kb goes by name, also for a member somebody has claimed", () => {
  const members = [
    { id: "m.alex", name: "Alex", personId: null, payHandle: null },
    { id: "m.hoang", name: "Hoang", personId: "tailscale:hoang@github", payHandle: null },
  ];
  expect(matchMemberForPerson({ id: "local:hoang", name: "Hoang", provider: "local" }, members)?.id).toBe("m.hoang");
});

describe("Local kb without identity provider (real kb)", () => {
  let localStore: KittyTestStore;

  beforeAll(async () => {
    localStore = await openKittyStore({ local: true });
  });

  afterAll(async () => {
    await localStore.stop();
  });

  test("refuses claim and unclaim for provider local and keeps existing parser/ask fallback", async () => {
    const who = await localStore.call(null, "ext.kitty.whoami", { groupId: "g.stuff" });
    expect(who.status).toBe("succeeded");
    expect((who.output as { person: { provider: string } }).person.provider).toBe("local");

    const claim = await localStore.call(null, "ext.kitty.claim", { groupId: "g.stuff", memberId: "m.alex" });
    expect(claim.status).toBe("failed");
    expect(claim.code).toBe("forbidden");
    expect(claim.message).toBe("kb does not know who you are here.");

    const unclaim = await localStore.call(null, "ext.kitty.unclaim", { groupId: "g.stuff" });
    expect(unclaim.status).toBe("failed");
    expect(unclaim.code).toBe("forbidden");

    // Local kb without identity still drafts "I paid 12 for dinner" using members[0] fallback as before
    const draft = await localStore.call(null, "ext.kitty.draft", { groupId: "g.stuff", text: "I paid 12 for dinner" });
    expect(draft.status).toBe("succeeded");
    const out = draft.output as { kind: string; draft?: { payerId: string } };
    expect(out.kind).toBe("draft");
    expect(out.draft?.payerId).toBe("m.alex");

    // Local kb "How much do I owe?" gives the settle-up plan as on main
    const ask = await localStore.call(null, "ext.kitty.ask", { groupId: "g.stuff", question: "How much do I owe?" });
    expect(ask.status).toBe("succeeded");
    expect((ask.output as { queryKind: string }).queryKind).toBe("settle_plan");
  });
});
