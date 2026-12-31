import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { KITTY_FIELDS } from "../../extensions/kitty/kitty/model.ts";
import {
  ANA_ID,
  ANA_LOGIN,
  BO_ID,
  BO_LOGIN,
  openKittyStore,
  type KittyTestStore,
} from "./kb-harness.ts";

const F = KITTY_FIELDS;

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

  test("undo of a claim uses Not me and undo of Not me uses claim, even for the linked person", async () => {
    const claim = { groupId: "g.stuff", memberId: "m.alex" };
    for (let attempt = 0; attempt < 2; attempt++) {
      expect((await store.call(ANA_LOGIN, "ext.kitty.claim", claim)).status).toBe("succeeded");
      const clear = await store.call(ANA_LOGIN, "node.update", { id: "m.alex", unsetProps: [{ field: F.personId }] });
      expect(clear.message).toContain("Use ext.kitty.unclaim.");
      expect((await store.call(ANA_LOGIN, "ext.kitty.unclaim", { groupId: claim.groupId })).status).toBe("succeeded");
      const set = await store.call(ANA_LOGIN, "node.update", {
        id: "m.alex", setProps: [{ field: F.personId, value: { t: "str", v: ANA_ID } }],
      });
      expect(set.message).toContain("kitty.f.personId is locked by kitty");
    }
  });

  test("with Trash off, neither delete nor putBack can change a link, even in a batch", async () => {
    expect((await store.call(ANA_LOGIN, "node.update", {
      id: "sys.extension.core",
      unsetProps: [{ field: "sys.f.trash.enabled" }],
      setProps: [{ field: "sys.f.trash.enabled", value: { t: "bool", v: false } }],
    })).status).toBe("succeeded");

    const id = "m.alex";
    const snapshot = async () => toWireNode(((await store.call(ANA_LOGIN, "node.get", { id, depth: 0 })).output as { node: Record<string, unknown> }).node);
    expect((await store.call(ANA_LOGIN, "ext.kitty.claim", { groupId: "g.stuff", memberId: id })).status).toBe("succeeded");
    const linked = { nodes: [await snapshot()], parent: null };
    for (const person of [ANA_LOGIN, BO_LOGIN]) {
      expect((await store.call(person, "node.delete", { id })).status).toBe("failed");
    }
    expect((await store.call(ANA_LOGIN, "ext.kitty.unclaim", { groupId: "g.stuff" })).status).toBe("succeeded");
    const plain = { nodes: [await snapshot()], parent: null };
    expect((await store.call(BO_LOGIN, "node.delete", { id })).status).toBe("succeeded");
    for (const opts of [{}, { caller: "program" }, { asPage: false }] as const) {
      const direct = await store.call(ANA_LOGIN, "node.putBack", linked, opts);
      expect(direct.message).toContain("kitty.f.personId is locked by kitty");
      const batch = await store.call(BO_LOGIN, "node.batch", { calls: [
        { action: "node.add", input: { id: "n.note", text: "Note", parent: null } },
        { action: "node.putBack", input: linked },
      ] }, opts);
      expect(batch.message).toContain("kitty.f.personId is locked by kitty");
      expect((await store.call(ANA_LOGIN, "node.get", { id: "n.note" })).status).toBe("failed");
    }
    const script = { subject: null, grant: { reads: "graph", actions: ["node.putBack"] } };
    expect((await store.call(ANA_LOGIN, "node.putBack", linked, { script, approved: true })).status).toBe("failed");
    expect((await store.call(ANA_LOGIN, "node.putBack", plain, { caller: "program" })).status).toBe("succeeded");
  });

  test("Trash protects the member until unclaimed and still restores personal notes", async () => {
    expect((await store.call(ANA_LOGIN, "node.update", {
      id: "sys.extension.core",
      unsetProps: [{ field: "sys.f.trash.enabled" }],
      setProps: [{ field: "sys.f.trash.enabled", value: { t: "bool", v: true } }],
    })).status).toBe("succeeded");
    const id = "m.sam";
    expect((await store.call(ANA_LOGIN, "ext.kitty.claim", { groupId: "g.stuff", memberId: id })).status).toBe("succeeded");
    expect((await store.call(BO_LOGIN, "node.delete", { id })).status).toBe("failed");
    const note = { id: "n.personal" };
    expect((await store.call(BO_LOGIN, "node.add", { ...note, parent: id, text: "Note" })).status).toBe("succeeded");
    expect((await store.call(BO_LOGIN, "node.delete", note)).status).toBe("succeeded");
    expect((await store.call(BO_LOGIN, "node.restore", note)).status).toBe("succeeded");
    expect((await store.call(ANA_LOGIN, "ext.kitty.unclaim", { groupId: "g.stuff" })).status).toBe("succeeded");
    expect((await store.call(BO_LOGIN, "node.delete", { id })).status).toBe("succeeded");
    expect((await store.call(BO_LOGIN, "node.restore", { id })).status).toBe("succeeded");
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
