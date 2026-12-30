import type { CallerKind, NodeId, Person } from "kb-ext-sdk";
import type { KittyMember } from "./model.ts";

export const NO_IDENTITY_MESSAGE = "kb does not know who you are here.";
export const UNKNOWN_SELF_MESSAGE = "Kitty does not know which member is you yet.";
export const WHO_MESSAGE = `${UNKNOWN_SELF_MESSAGE} Tap your name, or write who paid.`;
export const CLAIM_CALLERS: readonly CallerKind[] = ["person"];

/** Whether kb knows who this person is across devices (not null and not local computer account). */
export const isKnownPerson = (person: Person | null | undefined): person is Person =>
  Boolean(person && person.id.trim() && person.provider.trim() && person.provider !== "local");

export const displayPersonId = (personId: string): string => {
  const colon = personId.indexOf(":");
  return colon >= 0 && colon < personId.length - 1 ? personId.slice(colon + 1) : personId;
};

/** Somebody kb knows is a member only by their own link. A local kb cannot claim, so it goes by name. */
export function matchMemberForPerson(person: Person | null, members: readonly KittyMember[]): KittyMember | null {
  if (person === null) return null;
  const name = person.name.trim().toLowerCase();
  if (isKnownPerson(person)) return members.find((m) => m.personId === person.id) ?? null;
  return members.find((m) => m.name.trim().toLowerCase() === name) ?? null;
}

/** Shared by server and page: known unmatched people have no callerMemberId; local/unknown fall back to members[0]. */
export const callerMemberIdFor = (
  person: Person | null | undefined,
  member: KittyMember | null | undefined,
  members: readonly KittyMember[],
): NodeId | null => member?.id ?? (isKnownPerson(person) ? null : (members[0]?.id ?? null));
