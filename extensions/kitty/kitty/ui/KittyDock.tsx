import { useEffect, useMemo, useState } from "react";
import type { NodeId } from "kb-ext-sdk";
import { KittyChatPanel } from "./KittyChatPanel.tsx";
import {
  useKittyAiAvailable,
  useKittyGroupData,
  useKittyGroups,
  useKittyIdentityActions,
  useKittyUiFocus,
} from "./hooks.ts";
import { CloseIcon } from "./icons.tsx";
import { KITTY_STYLESHEET } from "./styles.ts";

interface DockToast {
  readonly text: string;
  readonly act?: string | undefined;
  readonly go?: (() => void) | undefined;
}

export function KittyDock({ onClose }: { readonly onClose: () => void }) {
  const groups = useKittyGroups();
  const focus = useKittyUiFocus();
  const aiAvailable = useKittyAiAvailable();
  const [pickedGroupId, setPickedGroupId] = useState<NodeId | null>(null);
  const [toast, setToast] = useState<DockToast | null>(null);

  useEffect(() => {
    if (!toast) return;
    const timer = window.setTimeout(() => setToast(null), toast.act ? 8000 : 5000);
    return () => window.clearTimeout(timer);
  }, [toast]);

  const activeGroupId = focus.groupId ?? pickedGroupId ?? groups[0]?.id ?? null;

  useEffect(() => {
    if (focus.groupId !== null) {
      setPickedGroupId(focus.groupId);
    }
  }, [focus.groupId]);

  const { group, members, expenses, callerMemberId, showClaimLine, refresh } = useKittyGroupData(activeGroupId);
  const { claiming, claim } = useKittyIdentityActions(group?.id, refresh, (text, act, go) => setToast({ text, act, go }));

  const scopedExpense = useMemo(
    () =>
      focus.expenseId !== null
        ? (expenses.find((e) => e.id === focus.expenseId) ?? null)
        : null,
    [expenses, focus.expenseId],
  );

  return (
    <aside
      aria-label="Kitty"
      className="kitty-root"
      style={{
        display: "flex",
        flexDirection: "column",
        height: "100%",
        width: "100%",
        position: "relative",
        borderLeft: "1px solid var(--kitty-hairline)",
        background: "var(--background)",
      }}
    >
      <style>{KITTY_STYLESHEET}</style>
      <header
        style={{
          height: "44px",
          flex: "none",
          borderBottom: "1px solid var(--kitty-hairline)",
          padding: "0 8px 0 14px",
          display: "flex",
          alignItems: "center",
          gap: "8px",
        }}
      >
        <h2
          style={{
            margin: 0,
            fontSize: "var(--type-ui, 13px)",
            fontWeight: 600,
            color: "var(--kitty-muted)",
          }}
        >
          Kitty
        </h2>
        {scopedExpense !== null ? (
          <span
            style={{
              display: "inline-flex",
              alignItems: "center",
              height: "20px",
              maxWidth: "170px",
              padding: "0 6px",
              borderRadius: "calc(var(--radius, 8px) - 2px)",
              background: "var(--kitty-chip-bg)",
              fontSize: "var(--type-label, 11px)",
              color: "var(--kitty-muted)",
              whiteSpace: "nowrap",
              overflow: "hidden",
              textOverflow: "ellipsis",
            }}
          >
            on {scopedExpense.description}
          </span>
        ) : groups.length > 1 ? (
          <select
            aria-label="Active Kitty group"
            value={activeGroupId ?? ""}
            onChange={(ev) => setPickedGroupId(ev.target.value || null)}
            style={{
              maxWidth: "160px",
              border: "1px solid var(--kitty-border)",
              borderRadius: "calc(var(--radius, 8px) - 2px)",
              background: "var(--background)",
              fontSize: "var(--type-label, 11px)",
              padding: "2px 6px",
            }}
          >
            {groups.map((g) => (
              <option key={g.id} value={g.id}>
                {g.name}
              </option>
            ))}
          </select>
        ) : (
          group && (
            <span style={{ fontSize: "var(--type-label, 11px)", color: "var(--kitty-faint)" }}>
              {group.name}
            </span>
          )
        )}
        <span style={{ flex: 1 }} />
        <button
          type="button"
          className="kitty-icon-btn"
          aria-label="Close Kitty dock"
          title="Close Kitty dock"
          onClick={onClose}
        >
          <CloseIcon size={15} />
        </button>
      </header>

      <div style={{ flex: 1, minHeight: 0 }}>
        {group === null ? (
          <div style={{ padding: "20px", fontSize: "var(--type-ui, 13px)", color: "var(--kitty-muted)" }}>
            <p style={{ margin: "0 0 8px", fontWeight: 500, color: "var(--foreground)" }}>
              No Kitty group yet.
            </p>
            <p style={{ margin: 0 }}>
              Create a node tagged <code>#kitty-group</code> and add <code>#kitty-member</code>{" "}
              references to start logging shared expenses.
            </p>
          </div>
        ) : (
          <KittyChatPanel
            key={group.id}
            group={group}
            members={members}
            callerMemberId={callerMemberId}
            scopedExpense={scopedExpense}
            aiAvailable={aiAvailable}
            onMutated={refresh}
            onToast={(text, act, go) => setToast({ text, act, go })}
            showClaimLine={showClaimLine}
            claiming={claiming}
            onClaim={(id) => void claim(id)}
          />
        )}
      </div>

      {toast && (
        <div
          role="status"
          style={{
            position: "absolute",
            top: "52px",
            left: "12px",
            right: "12px",
            zIndex: 20,
            borderRadius: "var(--radius, 8px)",
            border: "1px solid var(--kitty-border)",
            background: "var(--popover, var(--background))",
            color: "var(--popover-foreground, var(--foreground))",
            padding: "8px 10px",
            display: "flex",
            alignItems: "center",
            gap: "8px",
            fontSize: "var(--type-meta, 12px)",
            boxShadow: "var(--elevation-lifted, 0 4px 12px rgb(0 0 0 / 0.14))",
          }}
        >
          <span style={{ flex: 1 }}>{toast.text}</span>
          {toast.act && toast.go && (
            <button type="button" className="kitty-btn" onClick={toast.go}>
              {toast.act}
            </button>
          )}
          <button
            type="button"
            className="kitty-icon-btn"
            aria-label="Dismiss"
            onClick={() => setToast(null)}
          >
            <CloseIcon size={13} />
          </button>
        </div>
      )}
    </aside>
  );
}
