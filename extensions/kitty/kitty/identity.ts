import type { CallerKind, FailureCode, NodeId, Person } from "kb-ext-sdk";
import { makeKittyNodeId, type BatchCallItem } from "./ledger.ts";
import { KITTY_FIELDS, KITTY_TAGS, type KittyGroup, type KittyMember } from "./model.ts";

export const NO_IDENTITY_MESSAGE = "kb does not know who you are here.";
export const CLAIM_CALLERS: readonly CallerKind[] = ["person"];

export interface KittyPersonLike {
  readonly id?: string | null | undefined;
  readonly name?: string | null | undefined;
  readonly provider?: string | null | undefined;
  readonly login?: string | null | undefined;
}

export interface KnownPerson {
  readonly id: string;
  readonly name: string;
  readonly provider: string;
  readonly login?: string | undefined;
}

/**
 * Whether kb knows who this person is across devices (a configured identity
 * provider such as Tailscale or a reverse proxy, rather than `null` or the
 * local computer-account fallback `provider: "local"`).
 */
export function isKnownPerson(
  person: KittyPersonLike | null | undefined,
): person is KnownPerson {
  return (
    person !== null &&
    person !== undefined &&
    typeof person.id === "string" &&
    person.id.trim().length > 0 &&
    typeof person.provider === "string" &&
    person.provider.trim().length > 0 &&
    person.provider !== "local"
  );
}

/** Short human label for a stored `person.id` (e.g. `tailscale:ana@github` -> `ana@github`). */
export function displayPersonId(personId: string): string {
  const colon = personId.indexOf(":");
  return colon >= 0 && colon < personId.length - 1 ? personId.slice(colon + 1) : personId;
}

export function matchMemberForPerson(
  person: Pick<Person, "id" | "name" | "provider"> & { readonly login?: string | undefined } | null,
  members: readonly KittyMember[],
): KittyMember | null {
  if (person === null) return null;
  if (isKnownPerson(person)) {
    const byId = members.find((m) => m.personId === person.id);
    if (byId !== undefined) return byId;
    const login = person.login?.toLowerCase();
    if (login !== undefined) {
      const byLogin = members.find((m) => m.personId?.toLowerCase() === login);
      if (byLogin !== undefined) return byLogin;
    }
  }
  const name = person.name.trim().toLowerCase();
  return members.find((m) => m.personId === null && m.name.trim().toLowerCase() === name) ?? null;
}

export interface ResolvedCallerState {
  readonly callerPerson: { readonly id: string; readonly name: string; readonly provider: string } | null;
  readonly callerMemberId: NodeId | null;
  readonly callerName: string | null;
  /** The member ID explicitly linked to `callerPerson.id`, or null if unmatched or matched only by name. */
  readonly claimedSelfMemberId: NodeId | null;
  readonly showClaimLine: boolean;
}

/** Resolve page-side caller identity from `ext.kitty.whoami` and the group's members. */
export function resolveCallerState(
  person: KittyPersonLike | null | undefined,
  member: KittyMember | null | undefined,
  members: readonly KittyMember[],
): ResolvedCallerState {
  if (isKnownPerson(person)) {
    const callerPerson = {
      id: person.id,
      name: (typeof person.name === "string" && person.name.trim()) ? person.name : displayPersonId(person.id),
      provider: person.provider,
    };
    if (member !== null && member !== undefined) {
      return {
        callerPerson,
        callerMemberId: member.id,
        callerName: member.name,
        claimedSelfMemberId: member.personId === callerPerson.id ? member.id : null,
        showClaimLine: false,
      };
    }
    return {
      callerPerson,
      callerMemberId: null,
      callerName: callerPerson.name,
      claimedSelfMemberId: null,
      showClaimLine: true,
    };
  }

  // Unknown or local provider: preserve existing behaviour including members[0] fallback.
  let callerMemberId: NodeId | null = members[0]?.id ?? null;
  let callerName: string | null = members[0]?.name ?? null;
  if (member !== null && member !== undefined) {
    callerMemberId = member.id;
    callerName = member.name;
  } else if (typeof person?.name === "string" && person.name.trim().length > 0) {
    callerName = person.name;
  }
  return {
    callerPerson: null,
    callerMemberId,
    callerName,
    claimedSelfMemberId: null,
    showClaimLine: false,
  };
}

export type ClaimPlanResult =
  | {
      readonly ok: true;
      readonly kind: "update" | "create" | "noop";
      readonly memberId: NodeId;
      readonly memberName: string;
      readonly personId: string;
      readonly calls: readonly BatchCallItem[];
    }
  | {
      readonly ok: false;
      readonly code: FailureCode;
      readonly message: string;
      readonly details?: Readonly<Record<string, unknown>>;
    };

export function planClaimMember(args: {
  readonly person: KittyPersonLike | null | undefined;
  readonly group: KittyGroup;
  readonly members: readonly KittyMember[];
  readonly memberId?: NodeId | undefined;
  readonly newMemberId?: NodeId | undefined;
}): ClaimPlanResult {
  if (!isKnownPerson(args.person)) {
    return { ok: false, code: "forbidden", message: NO_IDENTITY_MESSAGE };
  }
  const person = args.person;
  const existingMine = args.members.find((m) => m.personId === person.id);

  if (args.memberId === undefined) {
    if (existingMine !== undefined) {
      return {
        ok: false,
        code: "conflict",
        message: `You are already linked to ${existingMine.name} in ${args.group.name}.`,
        details: { memberId: existingMine.id },
      };
    }
    const memberId = args.newMemberId ?? makeKittyNodeId("mem");
    const memberName =
      typeof person.name === "string" && person.name.trim().length > 0
        ? person.name.trim()
        : displayPersonId(person.id);
    return {
      ok: true,
      kind: "create",
      memberId,
      memberName,
      personId: person.id,
      calls: [
        {
          action: "node.add",
          input: {
            id: memberId,
            text: memberName,
            parent: null,
            tags: [KITTY_TAGS.member],
            props: [{ field: KITTY_FIELDS.personId, value: { t: "str", v: person.id } }],
          },
        },
        {
          action: "node.update",
          input: {
            id: args.group.id,
            setProps: [{ field: KITTY_FIELDS.members, value: { t: "ref", v: memberId } }],
          },
        },
      ],
    };
  }

  const target = args.members.find((m) => m.id === args.memberId);
  if (target === undefined) {
    return {
      ok: false,
      code: "not_found",
      message: `Member ${args.memberId} is not in group ${args.group.name}.`,
    };
  }
  if (target.personId !== null && target.personId !== person.id) {
    return {
      ok: false,
      code: "conflict",
      message: `${target.name} is already claimed by ${displayPersonId(target.personId)}.`,
      details: { memberId: target.id, claimedBy: target.personId },
    };
  }
  if (existingMine !== undefined && existingMine.id !== target.id) {
    return {
      ok: false,
      code: "conflict",
      message: `You are already linked to ${existingMine.name} in ${args.group.name}.`,
      details: { memberId: existingMine.id },
    };
  }
  if (target.personId === person.id) {
    return {
      ok: true,
      kind: "noop",
      memberId: target.id,
      memberName: target.name,
      personId: person.id,
      calls: [],
    };
  }
  return {
    ok: true,
    kind: "update",
    memberId: target.id,
    memberName: target.name,
    personId: person.id,
    calls: [
      {
        action: "node.update",
        input: {
          id: target.id,
          unsetProps: [{ field: KITTY_FIELDS.personId }],
          setProps: [{ field: KITTY_FIELDS.personId, value: { t: "str", v: person.id } }],
        },
      },
    ],
  };
}

export type UnclaimPlanResult =
  | {
      readonly ok: true;
      readonly memberId: NodeId;
      readonly memberName: string;
      readonly calls: readonly BatchCallItem[];
    }
  | {
      readonly ok: false;
      readonly code: FailureCode;
      readonly message: string;
    };

export function planUnclaimMember(args: {
  readonly person: KittyPersonLike | null | undefined;
  readonly group: KittyGroup;
  readonly members: readonly KittyMember[];
  readonly memberId: NodeId;
}): UnclaimPlanResult {
  if (!isKnownPerson(args.person)) {
    return { ok: false, code: "forbidden", message: NO_IDENTITY_MESSAGE };
  }
  const target = args.members.find((m) => m.id === args.memberId);
  if (target === undefined) {
    return {
      ok: false,
      code: "not_found",
      message: `Member ${args.memberId} is not in group ${args.group.name}.`,
    };
  }
  if (target.personId === null) {
    return {
      ok: false,
      code: "conflict",
      message: `${target.name} is not linked to anyone.`,
    };
  }
  if (target.personId !== args.person.id) {
    return {
      ok: false,
      code: "forbidden",
      message: "You can only unlink your own member.",
    };
  }
  return {
    ok: true,
    memberId: target.id,
    memberName: target.name,
    calls: [
      {
        action: "node.update",
        input: {
          id: target.id,
          unsetProps: [{ field: KITTY_FIELDS.personId }],
        },
      },
    ],
  };
}
