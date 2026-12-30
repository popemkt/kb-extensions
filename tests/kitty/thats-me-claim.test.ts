import { afterAll, beforeAll, describe, expect, test } from "bun:test";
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

  test("claim, idempotent re-claim, second claim by another person, and concurrent race", async () => {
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

    // Second claim by Bo fails naming Ana
    const c2 = await store.call(BO_LOGIN, "ext.kitty.claim", { groupId: "g.stuff", memberId: "m.alex" });
    expect(c2.status).toBe("failed");
    expect(c2.message).toContain(ANA_LOGIN);

    // Ana cannot claim a second member in the same group
    const twice = await store.call(ANA_LOGIN, "ext.kitty.claim", { groupId: "g.stuff", memberId: "m.sam" });
    expect(twice.status).toBe("failed");

    // Unclaim takes only the group and removes Ana's link
    const u1 = await store.call(ANA_LOGIN, "ext.kitty.unclaim", { groupId: "g.stuff" });
    expect(u1.status).toBe("succeeded");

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

  test("direct edit putting Ana's id on a free member by another person, script, or agent is refused; same for an existing link", async () => {
    const scriptGrant = { subject: "m.sam", grant: { read: ["self"], write: ["self"], actions: ["node.update"] } };

    // Free member m.sam: Bo, script, and agent try to write Ana's id
    const setAna = { id: "m.sam", setProps: [{ field: F.personId, value: { t: "str", v: ANA_ID } }] };
    expect((await store.call(BO_LOGIN, "node.update", setAna)).status).toBe("failed");
    expect((await store.call(ANA_LOGIN, "node.update", setAna, { script: scriptGrant })).status).toBe("failed");
    expect((await store.call(ANA_LOGIN, "node.update", setAna, { caller: "program" })).status).toBe("failed");
    expect((await store.call(ANA_LOGIN, "node.update", setAna, { asPage: false })).status).toBe("failed");

    // Existing link: Ana claims m.sam, then Bo, script, and agent try to overwrite or clear it
    expect((await store.call(ANA_LOGIN, "ext.kitty.claim", { groupId: "g.stuff", memberId: "m.sam" })).status).toBe("succeeded");

    const setBo = { id: "m.sam", unsetProps: [{ field: F.personId }], setProps: [{ field: F.personId, value: { t: "str", v: BO_ID } }] };
    const clear = { id: "m.sam", unsetProps: [{ field: F.personId }] };
    for (const payload of [setBo, clear]) {
      expect((await store.call(BO_LOGIN, "node.update", payload)).status).toBe("failed");
      expect((await store.call(ANA_LOGIN, "node.update", payload, { script: scriptGrant })).status).toBe("failed");
      expect((await store.call(ANA_LOGIN, "node.update", payload, { caller: "program" })).status).toBe("failed");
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

    // Bo tries to edit kitty.f.personId while untagged -> MUST BE REFUSED (guard watches the field on any node)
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

    // Create a member claimed by Ana, delete it (Trash is off by default), then Bo tries node.add under that same id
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
    // Ana links m.alex in g.stuff, and creates + links m.extra in a second group, then m.extra is also added to g.stuff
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

    // Add m.extra into g.stuff too -> double link exists in g.stuff
    expect(
      (await store.call(BO_LOGIN, "node.update", {
        id: "g.stuff",
        setProps: [{ field: F.members, value: { t: "ref", v: "m.extra" } }],
      })).status,
    ).toBe("succeeded");

    // Reader picks first in g.stuff's member order (m.alex)
    const who = await store.call(ANA_LOGIN, "ext.kitty.whoami", { groupId: "g.stuff" });
    expect(who.status).toBe("succeeded");
    expect((who.output as { member: { id: string } | null }).member?.id).toBe("m.alex");

    // "Not me" (unclaim with only groupId) removes BOTH links in g.stuff
    const unclaim = await store.call(ANA_LOGIN, "ext.kitty.unclaim", { groupId: "g.stuff" });
    expect(unclaim.status).toBe("succeeded");

    const whoAfter = await store.call(ANA_LOGIN, "ext.kitty.whoami", { groupId: "g.stuff" });
    expect((whoAfter.output as { member: unknown }).member).toBeNull();
  });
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
  });
});
