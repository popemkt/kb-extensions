import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import type { CommitCall, KbNode, NodeId, NodeWrite, Person } from "kb-ext-sdk";
import {
  KITTY_REFUSAL_PREFIX,
  commitTouchesMemberIdentity,
  kittyCommitRefusal,
} from "../../extensions/kitty/kitty/guard.ts";
import {
  CLAIM_CALLERS,
  NO_IDENTITY_MESSAGE,
  displayPersonId,
  isKnownPerson,
  matchMemberForPerson,
  planClaimMember,
  planUnclaimMember,
  resolveCallerState,
} from "../../extensions/kitty/kitty/identity.ts";
import { KITTY_FIELDS, KITTY_TAGS, type KittyGroup, type KittyMember } from "../../extensions/kitty/kitty/model.ts";

const F = KITTY_FIELDS;
const T = KITTY_TAGS;

const ANA: Person = {
  id: "tailscale:ana@github",
  name: "Ana Silva",
  provider: "tailscale",
  login: "ana@github",
};

const BO: Person = {
  id: "tailscale:bo@github",
  name: "Bo Chen",
  provider: "tailscale",
  login: "bo@github",
};

const LOCAL_OWNER: Person = {
  id: "local:popemkt",
  name: "popemkt",
  provider: "local",
  login: "popemkt",
};

function makeNode(
  id: NodeId,
  text: string,
  props: KbNode["props"],
  children: NodeId[] = [],
): KbNode {
  return {
    id,
    text,
    props,
    children,
    createdAt: "2026-12-30T10:00:00Z",
    updatedAt: "2026-12-30T10:00:00Z",
  };
}

function memberNode(id: NodeId, name: string, personId?: string): KbNode {
  return makeNode(id, name, {
    "sys.f.type": [{ t: "ref", v: T.member }],
    ...(personId !== undefined ? { [F.personId]: [{ t: "str", v: personId }] } : {}),
  });
}

function groupNode(id: NodeId, name: string, memberIds: readonly NodeId[]): KbNode {
  return makeNode(id, name, {
    "sys.f.type": [{ t: "ref", v: T.group }],
    [F.currency]: [{ t: "str", v: "EUR" }],
    [F.members]: memberIds.map((v) => ({ t: "ref", v })),
  });
}

function makeCall(
  graph: readonly KbNode[],
  writes: readonly NodeWrite[],
  opts: {
    readonly actor?: CommitCall["invocation"]["actor"];
    readonly person?: Person;
    readonly within?: CommitCall["within"];
  } = {},
): CommitCall {
  const byId = new Map(graph.map((n) => [n.id, n]));
  return {
    invocation: {
      id: "node.update",
      input: {},
      actor: opts.actor ?? "human",
      approved: true,
      ...(opts.person !== undefined ? { person: opts.person } : {}),
    },
    action: { id: "node.update", mode: { kind: "write" } },
    family: null,
    within: opts.within ?? [],
    signal: new AbortController().signal,
    writes,
    nodeOf: (id) => byId.get(id),
  };
}

const CLAIM_WITHIN: CommitCall["within"] = [{ id: "ext.kitty.claim", family: "kitty" }];
const UNCLAIM_WITHIN: CommitCall["within"] = [{ id: "ext.kitty.unclaim", family: "kitty" }];

describe("isKnownPerson and identity matching", () => {
  test("recognises configured identity providers and rejects null and provider local", () => {
    expect(isKnownPerson(null)).toBe(false);
    expect(isKnownPerson(undefined)).toBe(false);
    expect(isKnownPerson(LOCAL_OWNER)).toBe(false);
    expect(isKnownPerson({ id: "", name: "Blank", provider: "tailscale" })).toBe(false);
    expect(isKnownPerson({ id: "tailscale:ana@github", name: "Ana", provider: "" })).toBe(false);
    expect(isKnownPerson(ANA)).toBe(true);
    expect(isKnownPerson({ id: "header:bo", name: "Bo", provider: "header" })).toBe(true);
    expect(displayPersonId("tailscale:ana@github")).toBe("ana@github");
    expect(displayPersonId("plain")).toBe("plain");
  });

  test("matchMemberForPerson matches by person.id even after a display-name change, and never steals a claimed member by name", () => {
    const members: readonly KittyMember[] = [
      { id: "m.1", name: "P", personId: ANA.id, payHandle: null },
      { id: "m.2", name: "Bo Chen", personId: null, payHandle: null },
      { id: "m.3", name: "popemkt", personId: null, payHandle: null },
    ];

    // Ana renamed her Tailscale display name, still matched by stable person.id
    expect(matchMemberForPerson({ ...ANA, name: "Ana Renamed" }, members)?.id).toBe("m.1");

    // Bo matches unclaimed member by name without needing personId stored
    expect(matchMemberForPerson(BO, members)?.id).toBe("m.2");

    // Another person whose display name happens to be "P" does NOT match Ana's claimed member
    const imposter: Person = { id: "tailscale:imposter@github", name: "P", provider: "tailscale", login: "imposter@github" };
    expect(matchMemberForPerson(imposter, members)).toBeNull();

    // Local user still matches an unclaimed member by name, and ignores local: personId
    expect(matchMemberForPerson(LOCAL_OWNER, members)?.id).toBe("m.3");
  });

  test("resolveCallerState hides claim line and keeps members[0] fallback for local and null, and shows it for known unmatched person", () => {
    const members: readonly KittyMember[] = [
      { id: "m.p", name: "P", personId: null, payHandle: null },
      { id: "m.q", name: "Q", personId: BO.id, payHandle: null },
    ];

    // No identity (null): no prompt, members[0] fallback
    expect(resolveCallerState(null, null, members)).toEqual({
      callerPerson: null,
      callerMemberId: "m.p",
      callerName: "P",
      claimedSelfMemberId: null,
      showClaimLine: false,
    });

    // Local provider: treated as no identity — no prompt, members[0] fallback
    expect(resolveCallerState(LOCAL_OWNER, null, members)).toEqual({
      callerPerson: null,
      callerMemberId: "m.p",
      callerName: "popemkt",
      claimedSelfMemberId: null,
      showClaimLine: false,
    });

    // Known person (Ana) with no matching member: show claim line, no members[0] fallback
    expect(resolveCallerState(ANA, null, members)).toEqual({
      callerPerson: { id: ANA.id, name: ANA.name, provider: ANA.provider },
      callerMemberId: null,
      callerName: ANA.name,
      claimedSelfMemberId: null,
      showClaimLine: true,
    });

    // Known person (Bo) matched by stored personId: hide claim line, show Not me on m.q
    expect(resolveCallerState(BO, members[1]!, members)).toEqual({
      callerPerson: { id: BO.id, name: BO.name, provider: BO.provider },
      callerMemberId: "m.q",
      callerName: "Q",
      claimedSelfMemberId: "m.q",
      showClaimLine: false,
    });

    // Known person matched ONLY by name (personId === null): recognised, no claim line, no Not me
    const nameOnlyMember: KittyMember = { id: "m.ana", name: "Ana Silva", personId: null, payHandle: null };
    expect(resolveCallerState(ANA, nameOnlyMember, [nameOnlyMember])).toEqual({
      callerPerson: { id: ANA.id, name: ANA.name, provider: ANA.provider },
      callerMemberId: "m.ana",
      callerName: "Ana Silva",
      claimedSelfMemberId: null,
      showClaimLine: false,
    });
  });
});

describe("Kitty claim and unclaim action rules", () => {
  const group: KittyGroup = {
    id: "g.stuff",
    name: "Stuff",
    dates: "",
    currency: "EUR",
    memberIds: ["m.1", "m.2"],
  };
  const unclaimedMembers: readonly KittyMember[] = [
    { id: "m.1", name: "P", personId: null, payHandle: null },
    { id: "m.2", name: "Q", personId: null, payHandle: null },
  ];

  test("claim links an unclaimed member to currentPerson().id", () => {
    const plan = planClaimMember({ person: ANA, group, members: unclaimedMembers, memberId: "m.1" });
    expect(plan.ok).toBe(true);
    if (!plan.ok) return;
    expect(plan.kind).toBe("update");
    expect(plan.memberId).toBe("m.1");
    expect(plan.personId).toBe(ANA.id);
    expect(plan.calls).toEqual([
      {
        action: "node.update",
        input: {
          id: "m.1",
          unsetProps: [{ field: F.personId }],
          setProps: [{ field: F.personId, value: { t: "str", v: ANA.id } }],
        },
      },
    ]);
  });

  test("claim with no memberId ('Someone new') creates a new member with person.name already linked to person.id", () => {
    const plan = planClaimMember({
      person: ANA,
      group,
      members: unclaimedMembers,
      newMemberId: "kitty.mem.new1",
    });
    expect(plan.ok).toBe(true);
    if (!plan.ok) return;
    expect(plan.kind).toBe("create");
    expect(plan.memberId).toBe("kitty.mem.new1");
    expect(plan.memberName).toBe(ANA.name);
    expect(plan.calls).toEqual([
      {
        action: "node.add",
        input: {
          id: "kitty.mem.new1",
          text: ANA.name,
          parent: null,
          tags: [T.member],
          props: [{ field: F.personId, value: { t: "str", v: ANA.id } }],
        },
      },
      {
        action: "node.update",
        input: {
          id: group.id,
          setProps: [{ field: F.members, value: { t: "ref", v: "kitty.mem.new1" } }],
        },
      },
    ]);
  });

  test("second claim by another person fails with conflict naming who claimed it", () => {
    const members: readonly KittyMember[] = [
      { id: "m.1", name: "P", personId: ANA.id, payHandle: null },
      { id: "m.2", name: "Q", personId: null, payHandle: null },
    ];
    const plan = planClaimMember({ person: BO, group, members, memberId: "m.1" });
    expect(plan.ok).toBe(false);
    if (plan.ok) return;
    expect(plan.code).toBe("conflict");
    expect(plan.message).toContain("ana@github");
    expect(plan.details).toEqual({ memberId: "m.1", claimedBy: ANA.id });
  });

  test("one person cannot claim a second member or create Someone new in the same group", () => {
    const members: readonly KittyMember[] = [
      { id: "m.1", name: "P", personId: ANA.id, payHandle: null },
      { id: "m.2", name: "Q", personId: null, payHandle: null },
    ];
    const second = planClaimMember({ person: ANA, group, members, memberId: "m.2" });
    expect(second.ok).toBe(false);
    if (!second.ok) {
      expect(second.code).toBe("conflict");
      expect(second.message).toContain("P");
    }

    const someoneNew = planClaimMember({ person: ANA, group, members });
    expect(someoneNew.ok).toBe(false);
    if (!someoneNew.ok) {
      expect(someoneNew.code).toBe("conflict");
      expect(someoneNew.message).toContain("P");
    }
  });

  test("unclaim works on your own link and refuses someone else's link", () => {
    const members: readonly KittyMember[] = [
      { id: "m.1", name: "P", personId: ANA.id, payHandle: null },
      { id: "m.2", name: "Q", personId: BO.id, payHandle: null },
    ];

    const own = planUnclaimMember({ person: ANA, group, members, memberId: "m.1" });
    expect(own.ok).toBe(true);
    if (own.ok) {
      expect(own.calls).toEqual([
        {
          action: "node.update",
          input: { id: "m.1", unsetProps: [{ field: F.personId }] },
        },
      ]);
    }

    const other = planUnclaimMember({ person: ANA, group, members, memberId: "m.2" });
    expect(other.ok).toBe(false);
    if (!other.ok) {
      expect(other.code).toBe("forbidden");
    }
  });

  test("no identity (null or provider local) refuses both claim and unclaim", () => {
    for (const unknown of [null, LOCAL_OWNER]) {
      const c = planClaimMember({ person: unknown, group, members: unclaimedMembers, memberId: "m.1" });
      expect(c.ok).toBe(false);
      if (!c.ok) {
        expect(c.code).toBe("forbidden");
        expect(c.message).toBe(NO_IDENTITY_MESSAGE);
      }

      const u = planUnclaimMember({
        person: unknown,
        group,
        members: [{ id: "m.1", name: "P", personId: ANA.id, payHandle: null }],
        memberId: "m.1",
      });
      expect(u.ok).toBe(false);
      if (!u.ok) {
        expect(u.code).toBe("forbidden");
        expect(u.message).toBe(NO_IDENTITY_MESSAGE);
      }
    }
  });

  test("agent, script, and capture-device callers are excluded (callers: ['person'])", () => {
    expect(CLAIM_CALLERS).toEqual(["person"]);
    const kittySrc = readFileSync(new URL("../../extensions/kitty/kitty.ts", import.meta.url), "utf8");
    expect(kittySrc).toContain('id: "claim"');
    expect(kittySrc).toContain('id: "unclaim"');
    expect(kittySrc).toContain("callers: CLAIM_CALLERS");
  });
});

describe("Kitty commit guard for member identity links", () => {
  test("allows claim via ext.kitty.claim and unclaim via ext.kitty.unclaim for the signed-in person", () => {
    const m1Before = memberNode("m.1", "P");
    const m1After = memberNode("m.1", "P", ANA.id);
    const m2 = memberNode("m.2", "Q");
    const g = groupNode("g.stuff", "Stuff", ["m.1", "m.2"]);

    const claimCall = makeCall([g, m1Before, m2], [{ before: m1Before, after: m1After }], {
      person: ANA,
      within: CLAIM_WITHIN,
    });
    expect(commitTouchesMemberIdentity(claimCall)).toBe(true);
    expect(kittyCommitRefusal(claimCall, ["g.stuff"])).toBeNull();

    const unclaimCall = makeCall([g, m1After, m2], [{ before: m1After, after: m1Before }], {
      person: ANA,
      within: UNCLAIM_WITHIN,
    });
    expect(commitTouchesMemberIdentity(unclaimCall)).toBe(true);
    expect(kittyCommitRefusal(unclaimCall, ["g.stuff"])).toBeNull();
  });

  test("allows Someone new batch (new claimed member + group ref) via ext.kitty.claim", () => {
    const m1 = memberNode("m.1", "P");
    const mNew = memberNode("m.new", ANA.name, ANA.id);
    const gBefore = groupNode("g.stuff", "Stuff", ["m.1"]);
    const gAfter = groupNode("g.stuff", "Stuff", ["m.1", "m.new"]);

    const call = makeCall(
      [gBefore, m1],
      [
        { before: undefined, after: mNew },
        { before: gBefore, after: gAfter },
      ],
      { person: ANA, within: CLAIM_WITHIN },
    );
    expect(kittyCommitRefusal(call, ["g.stuff"])).toBeNull();
  });

  test("refuses second claim by another person (including concurrent race)", () => {
    const m1Before = memberNode("m.1", "P", ANA.id);
    const m1After = memberNode("m.1", "P", BO.id);
    const g = groupNode("g.stuff", "Stuff", ["m.1"]);

    const call = makeCall([g, m1Before], [{ before: m1Before, after: m1After }], {
      person: BO,
      within: CLAIM_WITHIN,
    });
    const msg = kittyCommitRefusal(call, ["g.stuff"]);
    expect(msg).toStartWith(KITTY_REFUSAL_PREFIX);
    expect(msg).toContain("ana@github");
  });

  test("refuses one person claiming two members in the same group, but allows different groups", () => {
    const m1 = memberNode("m.1", "P", ANA.id);
    const m2Before = memberNode("m.2", "Q");
    const m2After = memberNode("m.2", "Q", ANA.id);
    const mOtherGroupBefore = memberNode("m.3", "R");
    const mOtherGroupAfter = memberNode("m.3", "R", ANA.id);
    const gStuff = groupNode("g.stuff", "Stuff", ["m.1", "m.2"]);
    const gTrip = groupNode("g.trip", "Trip", ["m.3"]);

    // Same group -> refused
    const sameGroup = makeCall([gStuff, gTrip, m1, m2Before, mOtherGroupBefore], [{ before: m2Before, after: m2After }], {
      person: ANA,
      within: CLAIM_WITHIN,
    });
    const msg = kittyCommitRefusal(sameGroup, ["g.stuff", "g.trip"]);
    expect(msg).toStartWith(KITTY_REFUSAL_PREFIX);
    expect(msg).toContain("Stuff");

    // Different group -> allowed
    const otherGroup = makeCall(
      [gStuff, gTrip, m1, m2Before, mOtherGroupBefore],
      [{ before: mOtherGroupBefore, after: mOtherGroupAfter }],
      { person: ANA, within: CLAIM_WITHIN },
    );
    expect(kittyCommitRefusal(otherGroup, ["g.stuff", "g.trip"])).toBeNull();

    // Attaching a second member already claimed by Ana into g.stuff via group edit -> refused
    const m3Claimed = memberNode("m.3", "R", ANA.id);
    const gStuffAfter = groupNode("g.stuff", "Stuff", ["m.1", "m.2", "m.3"]);
    const groupEdit = makeCall(
      [gStuff, m1, m2Before, m3Claimed],
      [{ before: gStuff, after: gStuffAfter }],
      { person: ANA },
    );
    expect(kittyCommitRefusal(groupEdit, ["g.stuff"])).toStartWith(KITTY_REFUSAL_PREFIX);
  });

  test("refuses direct edit of kitty.f.personId outside ext.kitty.claim / ext.kitty.unclaim", () => {
    const m1Before = memberNode("m.1", "P");
    const m1After = memberNode("m.1", "P", ANA.id);
    const g = groupNode("g.stuff", "Stuff", ["m.1"]);

    // Even as human with valid person, direct node.update without ext.kitty.claim is refused
    const directSet = makeCall([g, m1Before], [{ before: m1Before, after: m1After }], {
      person: ANA,
      within: [],
    });
    expect(kittyCommitRefusal(directSet, ["g.stuff"])).toStartWith(KITTY_REFUSAL_PREFIX);

    // Direct edit setting someone else's personId is refused
    const directOther = makeCall([g, m1Before], [{ before: m1Before, after: memberNode("m.1", "P", BO.id) }], {
      person: ANA,
      within: [],
    });
    expect(kittyCommitRefusal(directOther, ["g.stuff"])).toContain("yourself");
  });

  test("refuses agent, script, and cli callers from modifying kitty.f.personId", () => {
    const m1Before = memberNode("m.1", "P");
    const m1After = memberNode("m.1", "P", ANA.id);
    const g = groupNode("g.stuff", "Stuff", ["m.1"]);

    for (const actor of ["agent", "script", "cli"] as const) {
      const call = makeCall([g, m1Before], [{ before: m1Before, after: m1After }], {
        actor,
        person: ANA,
        within: CLAIM_WITHIN,
      });
      const msg = kittyCommitRefusal(call, ["g.stuff"]);
      expect(msg).toStartWith(KITTY_REFUSAL_PREFIX);
      expect(msg).toContain("Only a person");
    }
  });

  test("refuses unclaiming someone else's member in the commit guard", () => {
    const m1Before = memberNode("m.1", "P", ANA.id);
    const m1After = memberNode("m.1", "P");
    const g = groupNode("g.stuff", "Stuff", ["m.1"]);

    const call = makeCall([g, m1Before], [{ before: m1Before, after: m1After }], {
      person: BO,
      within: UNCLAIM_WITHIN,
    });
    const msg = kittyCommitRefusal(call, ["g.stuff"]);
    expect(msg).toStartWith(KITTY_REFUSAL_PREFIX);
    expect(msg).toContain("own member");
  });

  test("refuses claim/unclaim in commit guard when there is no identity (undefined or provider local)", () => {
    const m1Before = memberNode("m.1", "P");
    const m1After = memberNode("m.1", "P", LOCAL_OWNER.id);
    const g = groupNode("g.stuff", "Stuff", ["m.1"]);

    const noPerson = makeCall([g, m1Before], [{ before: m1Before, after: memberNode("m.1", "P", ANA.id) }], {
      within: CLAIM_WITHIN,
    });
    expect(kittyCommitRefusal(noPerson, ["g.stuff"])).toContain(NO_IDENTITY_MESSAGE);

    const localPerson = makeCall([g, m1Before], [{ before: m1Before, after: m1After }], {
      person: LOCAL_OWNER,
      within: CLAIM_WITHIN,
    });
    expect(kittyCommitRefusal(localPerson, ["g.stuff"])).toContain(NO_IDENTITY_MESSAGE);
  });
});
