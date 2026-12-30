import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { KITTY_REFUSAL_PREFIX } from "../../extensions/kitty/kitty/guard.ts";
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

function toWireNode(raw: Record<string, unknown>): Record<string, unknown> {
  const rawChildren = Array.isArray(raw["children"]) ? raw["children"] : [];
  const children = rawChildren.map((c) => (typeof c === "string" ? c : String((c as { id: string }).id)));
  return {
    id: raw["id"],
    text: raw["text"] ?? "",
    props: raw["props"] ?? {},
    children,
    ...(typeof raw["order"] === "string" ? { order: raw["order"] } : {}),
    createdAt: raw["createdAt"],
    updatedAt: raw["updatedAt"],
  };
}

describe("Kitty link recovery: undo/redo, Trash, putBack, and backups (real kb)", () => {
  let store: KittyTestStore;

  beforeAll(async () => {
    store = await openKittyStore();
  });

  afterAll(async () => {
    await store.stop();
  });

  test("undo and redo of claim and of Not me work via field updates by the linked person", async () => {
    expect((await store.call(ANA_LOGIN, "ext.kitty.claim", { groupId: "g.stuff", memberId: "m.alex" })).status).toBe("succeeded");
    expect((await store.call(ANA_LOGIN, "node.update", { id: "m.alex", unsetProps: [{ field: F.personId }] })).status).toBe("succeeded");
    expect(
      (await store.call(ANA_LOGIN, "node.update", { id: "m.alex", setProps: [{ field: F.personId, value: { t: "str", v: ANA_ID } }] })).status,
    ).toBe("succeeded");

    expect((await store.call(ANA_LOGIN, "ext.kitty.unclaim", { groupId: "g.stuff" })).status).toBe("succeeded");
    expect(
      (await store.call(ANA_LOGIN, "node.update", { id: "m.alex", setProps: [{ field: F.personId, value: { t: "str", v: ANA_ID } }] })).status,
    ).toBe("succeeded");
    expect((await store.call(ANA_LOGIN, "node.update", { id: "m.alex", unsetProps: [{ field: F.personId }] })).status).toBe("succeeded");
  });

  test("delete and putBack with Trash off work for humans (single and batched), refuse tampered batches, and refuse agents/scripts", async () => {
    expect(
      (await store.call(ANA_LOGIN, "node.update", {
        id: "sys.extension.core",
        unsetProps: [{ field: "sys.f.trash.enabled" }],
        setProps: [{ field: "sys.f.trash.enabled", value: { t: "bool", v: false } }],
      })).status,
    ).toBe("succeeded");

    expect((await store.call(ANA_LOGIN, "ext.kitty.claim", { groupId: "g.stuff", memberId: "m.alex" })).status).toBe("succeeded");
    const snapRes = await store.call(ANA_LOGIN, "node.get", { id: "m.alex", depth: 0 });
    const alexWire = toWireNode((snapRes.output as { node: Record<string, unknown> }).node);

    // 1. Delete and putBack by Ana (linked human)
    expect((await store.call(ANA_LOGIN, "node.delete", { id: "m.alex" })).status).toBe("succeeded");
    expect((await store.call(ANA_LOGIN, "node.putBack", { nodes: [alexWire], parent: null })).status).toBe("succeeded");

    // 2. Delete and putBack by Bo (another human)
    expect((await store.call(BO_LOGIN, "node.delete", { id: "m.alex" })).status).toBe("succeeded");
    expect((await store.call(BO_LOGIN, "node.putBack", { nodes: [alexWire], parent: null })).status).toBe("succeeded");
    const who = await store.call(ANA_LOGIN, "ext.kitty.whoami", { groupId: "g.stuff" });
    expect((who.output as { member: { id: string } | null }).member?.id).toBe("m.alex");

    // 3. Agent (and script) cannot use node.putBack (top-level or batched) to restore a link
    // First prove an agent CAN put back an unlinked node, so Kitty's guard is what blocks the linked one.
    expect((await store.call(BO_LOGIN, "node.add", { id: "n.plain", text: "Plain", parent: null })).status).toBe("succeeded");
    const plainWire = toWireNode(((await store.call(BO_LOGIN, "node.get", { id: "n.plain", depth: 0 })).output as { node: Record<string, unknown> }).node);
    expect((await store.call(BO_LOGIN, "node.delete", { id: "n.plain" })).status).toBe("succeeded");
    expect((await store.call(ANA_LOGIN, "node.putBack", { nodes: [plainWire], parent: null }, { caller: "program" })).status).toBe("succeeded");

    expect((await store.call(BO_LOGIN, "node.delete", { id: "m.alex" })).status).toBe("succeeded");
    const agentPutBack = await store.call(ANA_LOGIN, "node.putBack", { nodes: [alexWire], parent: null }, { caller: "program" });
    expect(agentPutBack.status).toBe("failed");
    expect(agentPutBack.message).toContain(KITTY_REFUSAL_PREFIX);

    const agentBatchPutBack = await store.call(
      ANA_LOGIN,
      "node.batch",
      { calls: [{ action: "node.putBack", input: { nodes: [alexWire], parent: null } }] },
      { caller: "program" },
    );
    expect(agentBatchPutBack.status).toBe("failed");
    expect(agentBatchPutBack.message).toContain(KITTY_REFUSAL_PREFIX);

    const agentHttpPutBack = await store.call(ANA_LOGIN, "node.putBack", { nodes: [alexWire], parent: null }, { asPage: false });
    expect(agentHttpPutBack.status).toBe("failed");
    expect(agentHttpPutBack.message).toContain(KITTY_REFUSAL_PREFIX);

    // Script is also refused on node.putBack (blocked by kb's script reach guard, and Kitty's human-only rule)
    const scriptPutBack = await store.call(
      ANA_LOGIN,
      "node.putBack",
      { nodes: [alexWire], parent: null },
      { script: { subject: null, grant: { reads: "graph", actions: ["node.putBack"] } }, approved: true },
    );
    expect(scriptPutBack.status).toBe("failed");

    // Human restores m.alex cleanly
    expect((await store.call(BO_LOGIN, "node.putBack", { nodes: [alexWire], parent: null })).status).toBe("succeeded");

    // 4. Multi-row delete by Bo with Trash off, undone as one node.batch (putBack + sibling + group ref update)
    expect((await store.call(BO_LOGIN, "node.add", { id: "n.note", text: "Note", parent: null })).status).toBe("succeeded");
    const noteWire = toWireNode(((await store.call(BO_LOGIN, "node.get", { id: "n.note", depth: 0 })).output as { node: Record<string, unknown> }).node);
    expect(
      (await store.call(BO_LOGIN, "node.batch", {
        calls: [
          { action: "node.update", input: { id: "g.stuff", unsetProps: [{ field: F.members, value: { t: "ref", v: "m.alex" } }] } },
          { action: "node.delete", input: { id: "m.alex" } },
          { action: "node.delete", input: { id: "n.note" } },
        ],
      })).status,
    ).toBe("succeeded");

    const undoMulti = await store.call(BO_LOGIN, "node.batch", {
      calls: [
        { action: "node.putBack", input: { nodes: [alexWire], parent: null } },
        { action: "node.putBack", input: { nodes: [noteWire], parent: null } },
        { action: "node.update", input: { id: "g.stuff", setProps: [{ field: F.members, value: { t: "ref", v: "m.alex" } }] } },
      ],
    });
    expect(undoMulti.status).toBe("succeeded");

    // 5. Batch with a putBack PLUS a node.update putting Ana's link on a live member (m.sam) -> REFUSED!
    expect((await store.call(BO_LOGIN, "node.delete", { id: "n.note" })).status).toBe("succeeded");
    const smuggled = await store.call(BO_LOGIN, "node.batch", {
      calls: [
        { action: "node.putBack", input: { nodes: [noteWire], parent: null } },
        { action: "node.update", input: { id: "m.sam", setProps: [{ field: F.personId, value: { t: "str", v: ANA_ID } }] } },
      ],
    });
    expect(smuggled.status).toBe("failed");

    expect((await store.call(ANA_LOGIN, "ext.kitty.unclaim", { groupId: "g.stuff" })).status).toBe("succeeded");
  });

  test("Trash on + restore and emptying the Trash by someone else work", async () => {
    expect(
      (await store.call(ANA_LOGIN, "node.update", {
        id: "sys.extension.core",
        unsetProps: [{ field: "sys.f.trash.enabled" }],
        setProps: [{ field: "sys.f.trash.enabled", value: { t: "bool", v: true } }],
      })).status,
    ).toBe("succeeded");

    expect((await store.call(ANA_LOGIN, "node.add", { id: "m.trashable", text: "Trashable", parent: null, tags: [T.member] })).status).toBe("succeeded");
    expect((await store.call(ANA_LOGIN, "node.update", { id: "m.trashable", setProps: [{ field: F.personId, value: { t: "str", v: ANA_ID } }] })).status).toBe("succeeded");

    expect((await store.call(BO_LOGIN, "node.delete", { id: "m.trashable" })).status).toBe("succeeded");
    expect((await store.call(BO_LOGIN, "node.restore", { id: "m.trashable" })).status).toBe("succeeded");
    const afterRestore = await store.call(BO_LOGIN, "node.get", { id: "m.trashable", depth: 0 });
    expect(((afterRestore.output as { node: { props: Record<string, { v: string }[]> } }).node.props[F.personId] ?? [])[0]?.v).toBe(ANA_ID);

    expect((await store.call(BO_LOGIN, "node.delete", { id: "m.trashable" })).status).toBe("succeeded");
    const listed = await store.call(BO_LOGIN, "trash.list", { ids: ["m.trashable"] });
    expect(listed.status).toBe("succeeded");
    const seen = (listed.output as { seen: unknown }).seen;
    const purged = await store.call(BO_LOGIN, "node.purge", { ids: ["m.trashable"] }, { seen });
    expect(purged.status).toBe("succeeded");
  });

  test("real backup restored by someone else than the linked person succeeds with the link intact", async () => {
    expect((await store.call(ANA_LOGIN, "ext.kitty.claim", { groupId: "g.stuff", memberId: "m.alex" })).status).toBe("succeeded");
    const backed = await store.call(ANA_LOGIN, "store.backup", {});
    expect(backed.status).toBe("succeeded");
    const backupId = (backed.output as { backup: { id: string } }).backup.id;

    expect((await store.call(ANA_LOGIN, "ext.kitty.unclaim", { groupId: "g.stuff" })).status).toBe("succeeded");
    expect((await store.call(BO_LOGIN, "ext.kitty.claim", { groupId: "g.stuff", memberId: "m.alex" })).status).toBe("succeeded");

    const restored = await store.call(BO_LOGIN, "store.restore", { backup: backupId });
    expect(restored.status).toBe("succeeded");
    const who = await store.call(ANA_LOGIN, "ext.kitty.whoami", { groupId: "g.stuff" });
    expect((who.output as { member: { id: string } | null }).member?.id).toBe("m.alex");
    const alexProps = ((await store.call(BO_LOGIN, "node.get", { id: "m.alex", depth: 0 })).output as { node: { props: Record<string, { v: string }[]> } }).node.props;
    expect(alexProps[F.personId]?.[0]?.v).toBe(ANA_ID);
    expect(alexProps[F.personId]?.[0]?.v).not.toBe(BO_ID);
  });
});
