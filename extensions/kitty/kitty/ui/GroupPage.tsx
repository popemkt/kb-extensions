import { useEffect, useMemo, useRef, useState } from "react";
import type { NodeId } from "kb-ext-sdk";
import { NodeTags, invokeAction, type ViewProps } from "kb-ext-sdk/page";
import {
  computeBalances,
  computeSettleUpPlan,
  formatMinor,
  fromMinorUnits,
  toMinorUnits,
} from "../money.ts";
import { KITTY_REFUSAL_PREFIX } from "../guard.ts";
import {
  KITTY_CATEGORIES,
  KITTY_FIELDS,
  KITTY_TAGS,
  type EditProposal,
  type ExpenseCategory,
  type KittyExpense,
  type KittyGroupParams,
} from "../schema.ts";
import {
  filterAndSortExpenses,
  filterChipLabel,
  groupExpensesByDay,
  mergeFilterChips,
  parseSearchQuery,
  summarizeExpenses,
  type LedgerFilterChip,
  type LedgerSortDir,
  type LedgerSortKey,
} from "../search.ts";
import { KittyChatPanel } from "./KittyChatPanel.tsx";
import { setKittyUiFocus, useKittyAiAvailable, useKittyGroupData } from "./hooks.ts";
import {
  ChevronLeftIcon,
  CloseIcon,
  CurrencyIcon,
  ReceiptIcon,
  SearchIcon,
  UndoIcon,
  UserIcon,
  UsersIcon,
} from "./icons.tsx";
import { CATEGORY_COLORS, KITTY_STYLESHEET, tagChipStyle } from "./styles.ts";

type PhoneTab = "chat" | "ledger" | "balances";

interface ToastState {
  readonly text: string;
  readonly act?: string | undefined;
  readonly go?: (() => void) | undefined;
}

function todayDateIso(): string {
  return new Date().toISOString().slice(0, 10);
}

function formatEditSummary(summary: string): string {
  if (/\bAmount:/i.test(summary)) {
    return summary
      .replace(/;\s*origAmount:\s*\d+\s*→\s*\d+/gi, "")
      .replace(/\borigAmount:\s*\d+\s*→\s*\d+;\s*/gi, "")
      .trim();
  }
  return summary;
}

function formatEditActor(whoName: string, via: string): string {
  if (!via || whoName.trim().toLowerCase() === via.trim().toLowerCase()) {
    return whoName;
  }
  return `${whoName} · ${via}`;
}

/**
 * Tag default view for `#kitty-group`:
 * - Desktop (>720px): Look B following kb's design system — header, metadata rows,
 *   diverging balances bar, fewest-transfer settle-up plan with Mark paid + Undo,
 *   sentence search box with removable filter chips & quick toggles, sortable
 *   day-grouped ledger table with footer, and inline expense detail with audit timeline.
 * - Phone (<=720px, works down to 360px): Look A pocket-ledger — monospaced figures,
 *   debts in brackets, highlighter on proposals, Chat / Ledger / Balances tabs, and
 *   expense detail as a slide-in sheet with 44px targets.
 */
function cleanClaimError(message: string): string {
  return message.startsWith(KITTY_REFUSAL_PREFIX)
    ? message.slice(KITTY_REFUSAL_PREFIX.length).trim() || message
    : message;
}

export function GroupPage({ params, host }: ViewProps<KittyGroupParams>) {
  const isPage = host.placement === "page";
  const groupId = params.id;
  const {
    group,
    members,
    expenses,
    callerMemberId,
    claimedSelfMemberId,
    showClaimLine,
    loading,
    refresh,
  } = useKittyGroupData(groupId);
  const aiAvailable = useKittyAiAvailable();

  const [selectedExpId, setSelectedExpId] = useState<NodeId | null>(null);
  const [phoneTab, setPhoneTab] = useState<PhoneTab>("ledger");
  const [queryText, setQueryText] = useState("");
  const [chips, setChips] = useState<readonly LedgerFilterChip[]>([]);
  const [sort, setSort] = useState<{ readonly key: LedgerSortKey; readonly dir: LedgerSortDir }>({
    key: "date",
    dir: -1,
  });

  // Inline detail hand-editing
  const [editingField, setEditingField] = useState<"desc" | "amount" | "payer" | "category" | null>(null);
  const [editDraftVal, setEditDraftVal] = useState("");
  const [askEditText, setAskEditText] = useState("");
  const [inlineProposal, setInlineProposal] = useState<EditProposal | null>(null);
  const [addingMember, setAddingMember] = useState(false);
  const [newMemberName, setNewMemberName] = useState("");
  const [claiming, setClaiming] = useState(false);
  const [toast, setToast] = useState<ToastState | null>(null);
  const desktopScrollRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    setKittyUiFocus({ groupId: groupId ?? null, expenseId: selectedExpId });
    if (desktopScrollRef.current) {
      desktopScrollRef.current.scrollTop = 0;
    }
    return () => {
      setKittyUiFocus({ expenseId: null });
    };
  }, [groupId, selectedExpId]);

  const showToast = (text: string, act?: string, go?: () => void) => {
    setToast({ text, act, go });
  };

  useEffect(() => {
    if (!toast) return;
    const timer = window.setTimeout(() => setToast(null), toast.act ? 8000 : 5000);
    return () => window.clearTimeout(timer);
  }, [toast]);

  const today = todayDateIso();
  const baseCurrency = group?.currency ?? "EUR";
  const nameOf = (id: NodeId) => members.find((m) => m.id === id)?.name ?? id;

  const balances = useMemo(
    () =>
      computeBalances(
        members.map((m) => m.id),
        expenses,
      ),
    [members, expenses],
  );
  const settlePlan = useMemo(() => computeSettleUpPlan(balances), [balances]);

  const activeSpending = useMemo(
    () => expenses.filter((e) => !e.voided && e.status === "confirmed" && e.kind !== "transfer"),
    [expenses],
  );
  const totalSpent = useMemo(
    () => activeSpending.reduce((acc, e) => acc + e.amount, 0),
    [activeSpending],
  );
  const myBalance = useMemo(
    () => balances.find((b) => b.memberId === callerMemberId)?.net ?? 0,
    [balances, callerMemberId],
  );
  const maxAbsNet = useMemo(
    () => Math.max(1, ...balances.map((b) => Math.abs(b.net))),
    [balances],
  );

  const previewChips = useMemo(() => {
    if (!queryText.trim()) return [];
    return parseSearchQuery(queryText, {
      members,
      callerMemberId,
      baseCurrency,
      today,
    });
  }, [queryText, members, callerMemberId, baseCurrency, today]);

  const filteredRows = useMemo(
    () => filterAndSortExpenses(expenses, chips, sort, members, today),
    [expenses, chips, sort, members, today],
  );

  const dayGroups = useMemo(() => groupExpensesByDay(filteredRows), [filteredRows]);
  const summary = useMemo(
    () => summarizeExpenses(filteredRows, callerMemberId),
    [filteredRows, callerMemberId],
  );

  const selectedExpense = useMemo(
    () => (selectedExpId ? expenses.find((e) => e.id === selectedExpId) ?? null : null),
    [expenses, selectedExpId],
  );

  const applySearch = () => {
    if (previewChips.length === 0) return;
    setChips((prev) => mergeFilterChips(prev, previewChips));
    setQueryText("");
  };

  const toggleQuickChip = (chip: LedgerFilterChip) => {
    const sig = JSON.stringify(chip);
    const exists = chips.some((c) => JSON.stringify(c) === sig);
    setChips((prev) =>
      exists ? prev.filter((c) => JSON.stringify(c) !== sig) : mergeFilterChips(prev, [chip]),
    );
  };

  const handleMarkPaid = async (fromMemberId: NodeId, toMemberId: NodeId, amount: number) => {
    if (!group) return;
    const receipt = await invokeAction("ext.kitty.settle", {
      groupId: group.id,
      fromMemberId,
      toMemberId,
      amount,
      date: today,
    });
    if (receipt.status !== "succeeded") {
      showToast(`Could not record settle-up: ${receipt.message}`);
      return;
    }
    const out = receipt.output as { readonly expenseId?: string };
    refresh();
    showToast(
      `${nameOf(fromMemberId)} paid ${nameOf(toMemberId)} ${formatMinor(amount, baseCurrency)}. Logged as a settle-up.`,
      "Undo",
      out.expenseId
        ? () => {
            const id = out.expenseId!;
            void invokeAction("ext.kitty.void", {
              expenseId: id,
              via: "settle-up",
              prompt: "Undid settle-up",
            }).then(() => {
              refresh();
              setToast(null);
            });
          }
        : undefined,
    );
  };

  const handlePersonEdit = async (
    expense: KittyExpense,
    patch: Record<string, unknown>,
  ) => {
    const receipt = await invokeAction("ext.kitty.edit", {
      expenseId: expense.id,
      via: "person",
      patch,
    });
    setEditingField(null);
    if (receipt.status !== "succeeded") {
      showToast(`Edit failed: ${receipt.message}`);
      return;
    }
    const out = receipt.output as { readonly editId?: string; readonly summary?: string };
    refresh();
    showToast(
      `Saved: ${out.summary ?? "Updated expense"}`,
      "Undo",
      out.editId
        ? () => {
            void invokeAction("ext.kitty.revert", {
              expenseId: expense.id,
              editId: out.editId!,
            }).then(() => {
              refresh();
              setToast(null);
            });
          }
        : undefined,
    );
  };

  const handleAskToEdit = async (expense: KittyExpense) => {
    if (!group || !askEditText.trim()) return;
    const receipt = await invokeAction("ext.kitty.draft", {
      groupId: group.id,
      expenseId: expense.id,
      text: askEditText.trim(),
    });
    if (receipt.status !== "succeeded") {
      showToast(receipt.message);
      return;
    }
    const out = receipt.output as {
      readonly kind?: string;
      readonly proposal?: EditProposal;
      readonly message?: string;
    };
    if (out.kind === "edit-proposal" && out.proposal) {
      setInlineProposal(out.proposal);
      setAskEditText("");
    } else {
      showToast(out.message ?? "Could not turn that into an edit.");
    }
  };

  const applyInlineProposal = async () => {
    if (!inlineProposal) return;
    let receipt;
    if (inlineProposal.patch.voided === true) {
      receipt = await invokeAction("ext.kitty.void", {
        expenseId: inlineProposal.expenseId,
        via: "agent",
        prompt: inlineProposal.prompt,
      });
    } else if (inlineProposal.patch.voided === false) {
      receipt = await invokeAction("ext.kitty.restore", {
        expenseId: inlineProposal.expenseId,
        via: "agent",
        prompt: inlineProposal.prompt,
      });
    } else {
      const { voided: _v, ...restPatch } = inlineProposal.patch;
      receipt = await invokeAction("ext.kitty.edit", {
        expenseId: inlineProposal.expenseId,
        via: "agent",
        prompt: inlineProposal.prompt,
        patch: restPatch,
      });
    }
    if (receipt.status !== "succeeded") {
      showToast(`Could not apply edit: ${receipt.message}`);
      return;
    }
    const out = receipt.output as { readonly editId?: string };
    const summaryText = inlineProposal.summary;
    const expId = inlineProposal.expenseId;
    setInlineProposal(null);
    refresh();
    showToast(
      `Applied: ${summaryText}`,
      "Undo",
      out.editId
        ? () => {
            void invokeAction("ext.kitty.revert", { expenseId: expId, editId: out.editId! }).then(() => {
              refresh();
              setToast(null);
            });
          }
        : undefined,
    );
  };

  const unclaimedMembers = useMemo(
    () => members.filter((m) => m.personId === null),
    [members],
  );

  const handleUnclaim = async (memberId: NodeId) => {
    if (!group || claiming) return;
    setClaiming(true);
    try {
      const receipt = await invokeAction("ext.kitty.unclaim", {
        groupId: group.id,
        memberId,
      });
      refresh();
      if (receipt.status !== "succeeded") {
        showToast(cleanClaimError(receipt.message));
        return;
      }
      showToast("Link removed.");
    } finally {
      setClaiming(false);
    }
  };

  const handleClaim = async (memberId?: NodeId) => {
    if (!group || claiming) return;
    setClaiming(true);
    try {
      const receipt = await invokeAction(
        "ext.kitty.claim",
        memberId !== undefined ? { groupId: group.id, memberId } : { groupId: group.id },
      );
      refresh();
      if (receipt.status !== "succeeded") {
        showToast(cleanClaimError(receipt.message));
        return;
      }
      const out = receipt.output as { readonly memberId?: string; readonly memberName?: string };
      showToast(
        `You’re ${out.memberName ?? "linked"} here.`,
        "Not me",
        out.memberId
          ? () => {
              setToast(null);
              void handleUnclaim(out.memberId!);
            }
          : undefined,
      );
    } finally {
      setClaiming(false);
    }
  };

  const handleAddMember = async () => {
    const trimmed = newMemberName.trim();
    if (!group || !trimmed) return;
    const added = await invokeAction("node.add", {
      text: trimmed,
      parent: null,
      tags: [KITTY_TAGS.member],
    });
    if (added.status !== "succeeded") {
      showToast(`Could not create member: ${added.message}`);
      return;
    }
    const memberId = (added.output as { readonly id: string }).id;
    const link = await invokeAction("node.update", {
      id: group.id,
      setProps: [{ field: KITTY_FIELDS.members, value: { t: "ref", v: memberId } }],
    });
    if (link.status !== "succeeded") {
      showToast(`Could not attach member: ${link.message}`);
      return;
    }
    setNewMemberName("");
    setAddingMember(false);
    refresh();
  };

  if (!groupId) {
    return (
      <div className="kitty-root" style={{ padding: "24px" }}>
        <style>{KITTY_STYLESHEET}</style>
        <p style={{ color: "var(--kitty-muted)" }}>
          Open any node tagged <code>#kitty-group</code> to view its Kitty ledger.
        </p>
      </div>
    );
  }

  if (loading && group === null) {
    return (
      <div className="kitty-root" style={{ padding: "24px", color: "var(--kitty-muted)" }}>
        <style>{KITTY_STYLESHEET}</style>
        Loading group…
      </div>
    );
  }

  if (group === null) {
    return (
      <div className="kitty-root" style={{ padding: "24px", color: "var(--kitty-muted)" }}>
        <style>{KITTY_STYLESHEET}</style>
        Group not found.
      </div>
    );
  }

  const quickDefs: readonly { readonly label: string; readonly chip: LedgerFilterChip }[] = [
    ...(callerMemberId ? [{ label: "Involves me", chip: { kind: "person" as const, memberId: callerMemberId } }] : []),
    { label: "Food", chip: { kind: "category", category: "Food" } },
    { label: "Receipts", chip: { kind: "source", via: "scan" } },
    { label: "Yesterday", chip: { kind: "date", mode: "yesterday" } },
    { label: "Edited", chip: { kind: "edited", value: true } },
    { label: "Voided", chip: { kind: "voided", value: true } },
  ];

  const renderSplitSummary = (e: KittyExpense, compact = false) => {
    if (e.kind === "transfer") {
      const target = e.shares[0]?.memberId;
      return target ? `to ${nameOf(target)}` : "transfer";
    }
    const equal = e.shares.every((s) => (s.weight ?? 1) === (e.shares[0]?.weight ?? 1));
    if (equal) {
      if (e.shares.length === members.length && members.length > 0) return "Everyone";
      return e.shares.map((s) => nameOf(s.memberId)).join(", ");
    }
    const tot = e.shares.reduce((acc, s) => acc + (s.weight ?? 1), 0) || 1;
    const pcts = e.shares.map((s) => Math.round(((s.weight ?? 1) / tot) * 100)).join("/");
    if (compact) return `${pcts} split`;
    return `${pcts} (${e.shares.map((s) => nameOf(s.memberId)).join(", ")})`;
  };

  const renderSplitTitle = (e: KittyExpense): string => {
    if (e.kind === "transfer") return renderSplitSummary(e);
    const tot = e.shares.reduce((acc, s) => acc + (s.weight ?? 1), 0) || 1;
    return e.shares
      .map((s) => `${nameOf(s.memberId)} ${Math.round(((s.weight ?? 1) / tot) * 100)}%`)
      .join(", ");
  };

  const firstHintMember = members[1]?.name ?? members[0]?.name ?? "Ana";
  const secondHintMember = members[2]?.name ?? members[0]?.name ?? "Ben";
  const askEditPlaceholder = `e.g. "make it 60/40 ${firstHintMember}/${secondHintMember}", "${secondHintMember} wasn’t there", "it was 52"`;

  const renderExpenseDetail = (exp: KittyExpense, isSheet: boolean) => {
    const revertedIds = new Set(
      exp.edits.map((ed) => ed.revertsEditId).filter((id): id is NodeId => id !== null),
    );
    const totalWeight = exp.shares.reduce((acc, s) => acc + (s.weight ?? 1), 0) || 1;
    const myShareAmt =
      callerMemberId !== null
        ? (exp.shares.find((s) => s.memberId === callerMemberId)?.amount ?? 0)
        : 0;
    const mineText = exp.voided
      ? "Not counted while voided"
      : exp.kind === "transfer"
        ? exp.payerId === callerMemberId
          ? `You paid ${nameOf(exp.shares[0]?.memberId ?? "")}`
          : myShareAmt > 0
            ? `${nameOf(exp.payerId)} paid you`
            : "Not involved"
        : exp.payerId === callerMemberId
          ? `You fronted it; others owe you ${formatMinor(exp.amount - myShareAmt, baseCurrency)}`
          : myShareAmt > 0
            ? `You owe ${nameOf(exp.payerId)} ${formatMinor(myShareAmt, baseCurrency)}`
            : "Not involved";

    return (
      <div
        className={isSheet ? "kitty-sheet" : undefined}
        role={isSheet ? "dialog" : undefined}
        aria-modal={isSheet ? true : undefined}
        aria-label={exp.description}
        style={
          isSheet
            ? undefined
            : { maxWidth: "780px", margin: "0 auto", padding: "18px 28px 64px" }
        }
      >
        <div
          style={{
            display: "flex",
            alignItems: "center",
            justifyContent: "space-between",
            padding: isSheet ? "8px 14px" : "0 0 16px",
            borderBottom: isSheet ? "1px solid var(--kitty-border)" : "none",
          }}
        >
          <button
            type="button"
            className="kitty-btn"
            style={{ border: 0, paddingLeft: 0 }}
            onClick={() => {
              setSelectedExpId(null);
              setEditingField(null);
              setInlineProposal(null);
            }}
          >
            <ChevronLeftIcon size={15} />
            <span>Back to {group.name}</span>
          </button>
          <span style={{ fontSize: "var(--type-meta, 12px)", color: "var(--kitty-faint)" }}>
            {exp.date}
          </span>
        </div>

        <div style={{ flex: 1, minHeight: 0, overflowY: "auto", padding: isSheet ? "16px 16px 80px" : "0 0 80px" }}>
          <div style={{ display: "flex", flexDirection: "column", gap: "8px" }}>
            {editingField === "desc" ? (
              <div style={{ display: "flex", gap: "8px", alignItems: "center" }}>
                <input
                  aria-label="Expense description"
                  value={editDraftVal}
                  autoFocus
                  onChange={(ev) => setEditDraftVal(ev.target.value)}
                  onKeyDown={(ev) => {
                    if (ev.key === "Enter" && editDraftVal.trim()) {
                      void handlePersonEdit(exp, { description: editDraftVal.trim() });
                    }
                    if (ev.key === "Escape") setEditingField(null);
                  }}
                  style={{
                    flex: 1,
                    fontSize: "var(--type-title, 20px)",
                    fontWeight: 600,
                    border: 0,
                    borderBottom: "1px solid var(--kitty-primary)",
                    background: "transparent",
                  }}
                />
                <button
                  type="button"
                  className="kitty-btn-primary"
                  onClick={() => {
                    if (editDraftVal.trim()) {
                      void handlePersonEdit(exp, { description: editDraftVal.trim() });
                    }
                  }}
                >
                  Save
                </button>
                <button type="button" className="kitty-btn" onClick={() => setEditingField(null)}>
                  Cancel
                </button>
              </div>
            ) : (
              <h1 style={{ margin: 0, fontSize: "var(--type-title, 20px)", fontWeight: 600 }}>
                <button
                  type="button"
                  title="Rename expense"
                  onClick={() => {
                    setEditingField("desc");
                    setEditDraftVal(exp.description);
                  }}
                  style={{
                    border: 0,
                    background: "transparent",
                    padding: 0,
                    textAlign: "left",
                    textDecoration: exp.voided ? "line-through" : "none",
                    opacity: exp.voided ? 0.5 : 1,
                  }}
                >
                  {exp.description}
                </button>
              </h1>
            )}

            <div style={{ display: "flex", alignItems: "center", gap: "8px", flexWrap: "wrap" }}>
              <span style={tagChipStyle("#8b5cf6")}>
                <span style={{ opacity: 0.6 }}>#</span>kitty-expense
              </span>
              <span style={{ flex: 1 }} />
              {!exp.voided && (
                <button
                  type="button"
                  className="kitty-btn"
                  onClick={() => {
                    void invokeAction("ext.kitty.void", {
                      expenseId: exp.id,
                      via: "person",
                    }).then((r) => {
                      if (r.status === "succeeded") {
                        refresh();
                        const editId = (r.output as { readonly editId?: string }).editId;
                        showToast(
                          `Voided ${exp.description}.`,
                          "Undo",
                          editId
                            ? () => {
                                void invokeAction("ext.kitty.revert", {
                                  expenseId: exp.id,
                                  editId,
                                }).then(() => {
                                  refresh();
                                  setToast(null);
                                });
                              }
                            : undefined,
                        );
                      }
                    });
                  }}
                >
                  Void expense
                </button>
              )}
            </div>
          </div>

          {exp.voided && (
            <div
              role="status"
              style={{
                marginTop: "12px",
                display: "flex",
                alignItems: "center",
                gap: "10px",
                padding: "8px 12px",
                borderRadius: "var(--radius, 8px)",
                border: "1px solid color-mix(in oklab, var(--kitty-neg) 35%, transparent)",
                background: "color-mix(in oklab, var(--kitty-neg) 6%, transparent)",
                fontSize: "var(--type-meta, 12px)",
              }}
            >
              <span style={{ flex: 1 }}>
                Voided. It stays in the ledger but no longer counts toward balances.
              </span>
              <button
                type="button"
                className="kitty-btn"
                onClick={() => {
                  void invokeAction("ext.kitty.restore", {
                    expenseId: exp.id,
                    via: "person",
                  }).then((r) => {
                    if (r.status === "succeeded") {
                      refresh();
                      showToast(`Restored ${exp.description}.`);
                    }
                  });
                }}
              >
                Restore
              </button>
            </div>
          )}

          {/* Field rows */}
          <div style={{ marginTop: "16px", display: "flex", flexDirection: "column", gap: "2px" }}>
            <div className="kitty-frow">
              <span style={{ width: "106px", flex: "none", fontSize: "var(--type-ui, 13px)", color: "var(--kitty-muted)" }}>
                Amount
              </span>
              {editingField === "amount" ? (
                <span style={{ display: "inline-flex", alignItems: "center", gap: "6px" }}>
                  <input
                    aria-label="New amount"
                    inputMode="decimal"
                    value={editDraftVal}
                    autoFocus
                    onChange={(ev) => setEditDraftVal(ev.target.value)}
                    onKeyDown={(ev) => {
                      if (ev.key === "Enter") {
                        const major = Number.parseFloat(editDraftVal.replace(",", "."));
                        const minor = toMinorUnits(major, baseCurrency);
                        if (minor > 0) {
                          void handlePersonEdit(exp, {
                            amount: minor,
                            ...(exp.origCurrency === baseCurrency ? { origAmount: minor } : {}),
                          });
                        }
                      }
                      if (ev.key === "Escape") setEditingField(null);
                    }}
                    style={{
                      width: "96px",
                      border: "1px solid var(--kitty-primary)",
                      borderRadius: "4px",
                      padding: "2px 6px",
                      background: "var(--background)",
                    }}
                  />
                  <button
                    type="button"
                    className="kitty-btn-primary"
                    onClick={() => {
                      const major = Number.parseFloat(editDraftVal.replace(",", "."));
                      const minor = toMinorUnits(major, baseCurrency);
                      if (minor > 0) {
                        void handlePersonEdit(exp, {
                          amount: minor,
                          ...(exp.origCurrency === baseCurrency ? { origAmount: minor } : {}),
                        });
                      }
                    }}
                  >
                    Save
                  </button>
                  <button type="button" className="kitty-btn" onClick={() => setEditingField(null)}>
                    Cancel
                  </button>
                </span>
              ) : (
                <button
                  type="button"
                  className="kitty-field-btn kitty-num kitty-phone-mono"
                  onClick={() => {
                    setEditingField("amount");
                    setEditDraftVal(fromMinorUnits(exp.amount, baseCurrency).toFixed(2));
                  }}
                  style={{ fontWeight: 600 }}
                >
                  {formatMinor(exp.amount, baseCurrency)}
                  {exp.origCurrency !== baseCurrency && (
                    <span style={{ fontWeight: 400, fontSize: "var(--type-meta, 12px)", color: "var(--kitty-faint)" }}>
                      ({formatMinor(exp.origAmount, exp.origCurrency)} @ {exp.fxRate} on {exp.fxDate} ·{" "}
                      {exp.fxSource === "frankfurter"
                        ? "Frankfurter ECB"
                        : exp.fxSource === "group-last"
                          ? "group last"
                          : exp.fxSource}
                      )
                    </span>
                  )}
                </button>
              )}
            </div>

            <div className="kitty-frow">
              <span style={{ width: "106px", flex: "none", fontSize: "var(--type-ui, 13px)", color: "var(--kitty-muted)" }}>
                Paid by
              </span>
              {editingField === "payer" ? (
                <span style={{ display: "flex", gap: "5px", flexWrap: "wrap" }}>
                  {members.map((m) => (
                    <button
                      key={m.id}
                      type="button"
                      aria-pressed={m.id === exp.payerId}
                      className="kitty-pill"
                      onClick={() => void handlePersonEdit(exp, { payerId: m.id })}
                    >
                      {m.name}
                    </button>
                  ))}
                  <button type="button" className="kitty-btn" onClick={() => setEditingField(null)}>
                    Cancel
                  </button>
                </span>
              ) : (
                <button
                  type="button"
                  className="kitty-field-btn"
                  onClick={() => setEditingField("payer")}
                >
                  {nameOf(exp.payerId)}
                </button>
              )}
            </div>

            <div className="kitty-frow">
              <span style={{ width: "106px", flex: "none", fontSize: "var(--type-ui, 13px)", color: "var(--kitty-muted)" }}>
                Category
              </span>
              {editingField === "category" ? (
                <span style={{ display: "flex", gap: "5px", flexWrap: "wrap", alignItems: "center" }}>
                  {KITTY_CATEGORIES.map((c) => (
                    <button
                      key={c}
                      type="button"
                      aria-pressed={c === exp.category}
                      onClick={() => void handlePersonEdit(exp, { category: c })}
                      style={tagChipStyle(CATEGORY_COLORS[c], c === exp.category)}
                    >
                      #{c.toLowerCase()}
                    </button>
                  ))}
                  <button type="button" className="kitty-btn" onClick={() => setEditingField(null)}>
                    Cancel
                  </button>
                </span>
              ) : (
                <button
                  type="button"
                  onClick={() => setEditingField("category")}
                  style={tagChipStyle(CATEGORY_COLORS[exp.category] ?? CATEGORY_COLORS.Other)}
                >
                  <span style={{ opacity: 0.6 }}>#</span>
                  {exp.category.toLowerCase()}
                </button>
              )}
            </div>

            <div className="kitty-frow">
              <span style={{ width: "106px", flex: "none", fontSize: "var(--type-ui, 13px)", color: "var(--kitty-muted)" }}>
                Source
              </span>
              <span style={{ fontSize: "var(--type-ui, 13px)" }}>
                {exp.via}
                {exp.createdById ? ` · logged by ${nameOf(exp.createdById)}` : ""}
              </span>
            </div>

            {callerMemberId !== null && (
              <div className="kitty-frow">
                <span style={{ width: "106px", flex: "none", fontSize: "var(--type-ui, 13px)", color: "var(--kitty-muted)" }}>
                  Your share
                </span>
                <span
                  className="kitty-num kitty-phone-mono"
                  style={{
                    fontSize: "var(--type-ui, 13px)",
                    color: exp.voided
                      ? "var(--kitty-faint)"
                      : exp.payerId === callerMemberId
                        ? "var(--kitty-pos)"
                        : myShareAmt > 0
                          ? "var(--kitty-neg)"
                          : "var(--kitty-faint)",
                  }}
                >
                  {mineText}
                </span>
              </div>
            )}
          </div>

          {/* Ask to edit */}
          <section aria-label="Ask to edit" style={{ marginTop: "18px" }}>
            <h2
              style={{
                margin: "0 0 6px",
                fontSize: "var(--type-meta, 12px)",
                fontWeight: 500,
                textTransform: "uppercase",
                color: "var(--kitty-faint)",
              }}
            >
              Ask to edit
            </h2>
            <div style={{ display: "flex", gap: "6px" }}>
              <input
                aria-label="Ask Kitty to edit this expense"
                value={askEditText}
                onChange={(ev) => setAskEditText(ev.target.value)}
                onKeyDown={(ev) => {
                  if (ev.key === "Enter") {
                    ev.preventDefault();
                    void handleAskToEdit(exp);
                  }
                }}
                placeholder={askEditPlaceholder}
                style={{
                  flex: 1,
                  minWidth: 0,
                  border: "1px solid var(--kitty-border)",
                  borderRadius: "calc(var(--radius, 8px) - 2px)",
                  padding: "6px 10px",
                  fontSize: "var(--type-ui, 13px)",
                  background: "var(--background)",
                }}
              />
              <button
                type="button"
                className="kitty-btn-primary"
                disabled={!askEditText.trim()}
                onClick={() => void handleAskToEdit(exp)}
              >
                Propose
              </button>
            </div>
            {inlineProposal && inlineProposal.expenseId === exp.id && (
              <div className="kitty-proposal" style={{ marginTop: "8px" }}>
                <div style={{ fontWeight: 600, fontSize: "var(--type-meta, 12px)" }}>
                  Proposed change ({formatEditSummary(inlineProposal.summary)})
                </div>
                {inlineProposal.changes
                  .filter(
                    (c) =>
                      !(
                        c.field === "origAmount" &&
                        inlineProposal.changes.some((other) => other.field === "amount")
                      ),
                  )
                  .map((c, idx) => (
                    <div key={idx} className="kitty-num" style={{ fontSize: "var(--type-meta, 12px)" }}>
                      <strong>
                        {c.field === "payerId"
                          ? "Paid by"
                          : c.field === "description"
                            ? "Name"
                            : c.field.charAt(0).toUpperCase() + c.field.slice(1)}
                        :
                      </strong>{" "}
                      <span style={{ textDecoration: "line-through", color: "var(--kitty-faint)" }}>
                        {c.field === "amount"
                          ? formatMinor(Number(c.old), baseCurrency)
                          : c.field === "payerId"
                            ? nameOf(String(c.old))
                            : typeof c.old === "string"
                              ? c.old
                              : JSON.stringify(c.old)}
                      </span>{" "}
                      →{" "}
                      <span>
                        {c.field === "amount"
                          ? formatMinor(Number(c.new), baseCurrency)
                          : c.field === "payerId"
                            ? nameOf(String(c.new))
                            : typeof c.new === "string"
                              ? c.new
                              : JSON.stringify(c.new)}
                      </span>
                    </div>
                  ))}
                <div style={{ display: "flex", gap: "8px" }}>
                  <button
                    type="button"
                    className="kitty-btn-primary"
                    onClick={() => void applyInlineProposal()}
                  >
                    Apply
                  </button>
                  <button
                    type="button"
                    className="kitty-btn"
                    onClick={() => setInlineProposal(null)}
                  >
                    Cancel
                  </button>
                </div>
              </div>
            )}
          </section>

          {/* Split */}
          <section aria-label="Split" style={{ marginTop: "22px" }}>
            <h2
              style={{
                margin: "0 0 8px",
                fontSize: "var(--type-meta, 12px)",
                fontWeight: 500,
                textTransform: "uppercase",
                color: "var(--kitty-faint)",
              }}
            >
              Split ({exp.shares.length})
            </h2>
            <div style={{ display: "flex", flexDirection: "column" }}>
              {members.map((m) => {
                const sh = exp.shares.find((s) => s.memberId === m.id);
                const on = sh !== undefined;
                const pct = on ? Math.round(((sh.weight ?? 1) / totalWeight) * 100) : 0;
                return (
                  <div
                    key={m.id}
                    style={{
                      display: "flex",
                      alignItems: "center",
                      gap: "12px",
                      padding: "6px 0",
                      borderBottom: "1px solid var(--kitty-hairline)",
                      opacity: on ? 1 : 0.55,
                    }}
                  >
                    <button
                      type="button"
                      aria-pressed={on}
                      className="kitty-pill"
                      style={{ minWidth: "92px", justifyContent: "flex-start" }}
                      onClick={() => {
                        const nextIds = on
                          ? exp.shares.filter((s) => s.memberId !== m.id).map((s) => s.memberId)
                          : members
                              .filter((mem) => mem.id === m.id || exp.shares.some((s) => s.memberId === mem.id))
                              .map((mem) => mem.id);
                        if (nextIds.length === 0) {
                          showToast("At least one person must be in the split.");
                          return;
                        }
                        void handlePersonEdit(exp, {
                          shares: nextIds.map((memberId) => ({ memberId, weight: 1 })),
                        });
                      }}
                    >
                      <span style={{ opacity: on ? 1 : 0.4 }}>{on ? "✓" : "+"}</span>
                      <span>{m.name}</span>
                    </button>
                    <span
                      className="kitty-num"
                      style={{ width: "54px", fontSize: "var(--type-meta, 12px)", color: "var(--kitty-faint)" }}
                    >
                      {on ? `${pct}%` : "not in"}
                    </span>
                    <span
                      className="kitty-num kitty-phone-mono"
                      style={{ marginLeft: "auto", fontSize: "var(--type-ui, 13.5px)", fontWeight: 500 }}
                    >
                      {on ? formatMinor(sh.amount, baseCurrency) : "—"}
                    </span>
                  </div>
                );
              })}
            </div>
          </section>

          {/* Receipt */}
          {(exp.receipt || exp.items.length > 0) && (
            <section aria-label="Receipt" style={{ marginTop: "20px" }}>
              <h2
                style={{
                  margin: "0 0 8px",
                  fontSize: "var(--type-meta, 12px)",
                  fontWeight: 500,
                  textTransform: "uppercase",
                  color: "var(--kitty-faint)",
                }}
              >
                Receipt
              </h2>
              <div style={{ display: "flex", gap: "14px", flexWrap: "wrap", alignItems: "flex-start" }}>
                {exp.receipt && (
                  <img
                    src={`/${exp.receipt.replace(/^\//, "")}`}
                    alt={`Receipt for ${exp.description}`}
                    style={{
                      maxWidth: "200px",
                      maxHeight: "260px",
                      borderRadius: "var(--radius, 8px)",
                      border: "1px solid var(--kitty-border)",
                      objectFit: "contain",
                    }}
                  />
                )}
                {exp.items.length > 0 && (
                  <div
                    className="kitty-num"
                    style={{
                      minWidth: "200px",
                      border: "1px solid var(--kitty-border)",
                      borderRadius: "calc(var(--radius, 8px) - 2px)",
                      padding: "10px",
                      fontFamily: "var(--kitty-mono)",
                      fontSize: "11px",
                    }}
                  >
                    {exp.items.map((it) => (
                      <div key={it.id} style={{ display: "flex", justifyContent: "space-between", gap: "12px" }}>
                        <span>{it.text}</span>
                        <span>{formatMinor(it.amount, exp.origCurrency)}</span>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </section>
          )}

          {/* Edits timeline */}
          <section aria-label="Edits" style={{ marginTop: "22px" }}>
            <h2
              style={{
                margin: "0 0 6px",
                fontSize: "var(--type-meta, 12px)",
                fontWeight: 500,
                textTransform: "uppercase",
                color: "var(--kitty-faint)",
              }}
            >
              Edits ({exp.edits.length})
            </h2>
            {exp.edits.map((rec) => {
              const isReverted = revertedIds.has(rec.id);
              return (
                <div
                  key={rec.id}
                  style={{
                    display: "flex",
                    alignItems: "flex-start",
                    gap: "10px",
                    padding: "9px 0",
                    borderBottom: "1px solid var(--kitty-hairline)",
                    opacity: isReverted ? 0.55 : 1,
                  }}
                >
                  <div style={{ flex: 1, minWidth: 0 }}>
                    <div style={{ fontSize: "var(--type-ui, 13px)", fontWeight: 500, lineHeight: 1.4 }}>
                      {formatEditSummary(rec.summary)}
                    </div>
                    <div
                      style={{
                        display: "flex",
                        alignItems: "center",
                        gap: "6px",
                        flexWrap: "wrap",
                        marginTop: "3px",
                        fontSize: "var(--type-meta, 12px)",
                        color: "var(--kitty-faint)",
                      }}
                    >
                      <span>
                        {formatEditActor(rec.whoName, rec.via)} · {rec.when.replace("T", " ").slice(0, 16)}
                      </span>
                      <span style={tagChipStyle("#ec4899")}>#kitty-edit</span>
                    </div>
                    {rec.prompt && (
                      <div style={{ marginTop: "3px", fontSize: "var(--type-meta, 12px)", color: "var(--kitty-muted)" }}>
                        {rec.via === "agent" ? `Asked: “${rec.prompt}”` : rec.prompt}
                      </div>
                    )}
                  </div>
                  {!isReverted ? (
                    <button
                      type="button"
                      className="kitty-btn"
                      style={{ padding: "4px 8px", flex: "none" }}
                      onClick={() => {
                        void invokeAction("ext.kitty.revert", {
                          expenseId: exp.id,
                          editId: rec.id,
                        }).then((r) => {
                          if (r.status === "succeeded") {
                            refresh();
                            showToast(`Reverted on ${exp.description}. The revert is its own #kitty-edit.`);
                          } else {
                            showToast(r.message);
                          }
                        });
                      }}
                    >
                      <UndoIcon size={12} />
                      <span>Revert</span>
                    </button>
                  ) : (
                    <span style={{ fontSize: "var(--type-label, 11px)", color: "var(--kitty-faint)", flex: "none" }}>
                      reverted
                    </span>
                  )}
                </div>
              );
            })}
            <p style={{ marginTop: "8px", fontSize: "var(--type-label, 11px)", color: "var(--kitty-faint)" }}>
              Every change writes a #kitty-edit child in the same transaction. Reverting adds a new record.
            </p>
          </section>
        </div>
      </div>
    );
  };

  const renderBalancesAndSettle = (isPhone: boolean) => (
    <div className={isPhone ? undefined : "kitty-two-col"} style={isPhone ? { display: "flex", flexDirection: "column", gap: "24px" } : undefined}>
      <section aria-label="Balances">
        <h2
          style={{
            margin: "0 0 8px",
            fontSize: isPhone ? "18px" : "var(--type-meta, 12px)",
            fontWeight: isPhone ? 800 : 500,
            textTransform: isPhone ? "none" : "uppercase",
            color: isPhone ? "var(--foreground)" : "var(--kitty-faint)",
          }}
        >
          {isPhone ? "Where everyone stands" : `Balances (${balances.length})`}
        </h2>
        {balances.length === 0 && (
          <p style={{ margin: 0, fontSize: "var(--type-ui, 13px)", color: "var(--kitty-muted)" }}>
            No members yet. Add members to start tracking balances.
          </p>
        )}
        {balances.map((b) => {
          const pct = `${Math.round((Math.abs(b.net) / maxAbsNet) * 100)}%`;
          return (
            <div
              key={b.memberId}
              style={{
                display: "flex",
                alignItems: "center",
                gap: "10px",
                minHeight: isPhone ? "42px" : "28px",
                borderBottom: isPhone ? "1px solid var(--kitty-hairline)" : "none",
              }}
            >
              <span style={{ width: "64px", fontSize: "var(--type-ui, 13px)", fontWeight: isPhone ? 600 : 400, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                {nameOf(b.memberId)}
              </span>
              <span style={{ flex: 1, display: "flex", alignItems: "center", height: "12px" }}>
                <span
                  style={{
                    flex: 1,
                    display: "flex",
                    justifyContent: "flex-end",
                    height: "5px",
                    background: "var(--kitty-chip-bg)",
                    borderRadius: "2px 0 0 2px",
                  }}
                >
                  <span
                    style={{
                      width: b.net < 0 ? pct : "0%",
                      background: "color-mix(in oklab, var(--kitty-neg) 70%, transparent)",
                      borderRadius: "2px 0 0 2px",
                    }}
                  />
                </span>
                <span style={{ width: "1px", height: "11px", background: "var(--kitty-rule)", flex: "none" }} />
                <span
                  style={{
                    flex: 1,
                    display: "flex",
                    height: "5px",
                    background: "var(--kitty-chip-bg)",
                    borderRadius: "0 2px 2px 0",
                  }}
                >
                  <span
                    style={{
                      width: b.net > 0 ? pct : "0%",
                      background: "color-mix(in oklab, var(--success, #68b457) 80%, transparent)",
                      borderRadius: "0 2px 2px 0",
                    }}
                  />
                </span>
              </span>
              <span
                className="kitty-num kitty-phone-mono"
                style={{
                  width: "82px",
                  textAlign: "right",
                  fontSize: "var(--type-meta, 12px)",
                  fontWeight: 600,
                  color:
                    b.net < 0
                      ? "var(--kitty-neg)"
                      : b.net > 0
                        ? "var(--kitty-pos)"
                        : "var(--kitty-faint)",
                }}
              >
                {formatMinor(b.net, baseCurrency, isPhone ? { brackets: true } : { signed: true })}
              </span>
            </div>
          );
        })}
      </section>

      <section aria-label="Settle up">
        <h2
          style={{
            margin: "0 0 8px",
            fontSize: isPhone ? "18px" : "var(--type-meta, 12px)",
            fontWeight: isPhone ? 800 : 500,
            textTransform: isPhone ? "none" : "uppercase",
            color: isPhone ? "var(--foreground)" : "var(--kitty-faint)",
          }}
        >
          {isPhone ? `Settle up (${settlePlan.length})` : `Settle up (${settlePlan.length})`}
        </h2>
        {settlePlan.length === 0 ? (
          <p style={{ margin: 0, fontSize: "var(--type-ui, 13px)", color: "var(--kitty-muted)" }}>
            Everyone is square. Nothing to pay.
          </p>
        ) : (
          settlePlan.map((t, idx) => (
            <div
              key={`${t.fromMemberId}-${t.toMemberId}-${idx}`}
              style={{
                display: "flex",
                alignItems: "center",
                gap: "10px",
                padding: isPhone ? "9px 0" : "4px 0",
                borderBottom: isPhone ? "1px solid var(--kitty-hairline)" : "none",
              }}
            >
              <span style={{ flex: 1, minWidth: 0, fontSize: "var(--type-ui, 13px)" }}>
                <strong>{nameOf(t.fromMemberId)}</strong>{" "}
                <span style={{ color: "var(--kitty-faint)" }}>pays</span>{" "}
                <strong>{nameOf(t.toMemberId)}</strong>
              </span>
              <span className="kitty-num kitty-phone-mono" style={{ fontSize: "var(--type-ui, 13px)", fontWeight: 600 }}>
                {formatMinor(t.amount, baseCurrency)}
              </span>
              <button
                type="button"
                className={isPhone ? "kitty-btn-primary" : "kitty-btn"}
                style={isPhone ? { padding: "5px 12px" } : { padding: "3px 9px" }}
                onClick={() => void handleMarkPaid(t.fromMemberId, t.toMemberId, t.amount)}
              >
                Mark paid
              </button>
            </div>
          ))
        )}
        <p style={{ margin: "6px 0 0", fontSize: "var(--type-label, 11px)", color: "var(--kitty-faint)" }}>
          Fewest transfers that square everyone.
        </p>
      </section>
    </div>
  );

  const renderSearchAndFilters = (isPhone: boolean) => (
    <div style={{ display: "flex", flexDirection: "column", gap: "8px" }}>
      <div
        style={{
          display: "flex",
          alignItems: "center",
          gap: "8px",
          border: "1px solid var(--kitty-border)",
          borderRadius: isPhone ? "2px" : "calc(var(--radius, 8px) - 2px)",
          padding: "4px 6px 4px 10px",
          background: "var(--background)",
        }}
      >
        <SearchIcon size={14} color="var(--kitty-faint)" />
        <input
          aria-label="Search the ledger"
          value={queryText}
          onChange={(ev) => setQueryText(ev.target.value)}
          onKeyDown={(ev) => {
            if (ev.key === "Enter") {
              ev.preventDefault();
              applySearch();
            }
            if (ev.key === "Escape") setQueryText("");
          }}
          placeholder="food over 20 Ana paid this week, receipts, edited…"
          style={{
            flex: 1,
            minWidth: 0,
            height: isPhone ? "40px" : "26px",
            border: 0,
            outline: "none",
            background: "transparent",
            fontSize: "var(--type-ui, 13px)",
          }}
        />
        {queryText.trim() && (
          <button type="button" className="kitty-btn-primary" onClick={applySearch}>
            Filter
          </button>
        )}
      </div>

      {previewChips.length > 0 && (
        <div
          aria-live="polite"
          style={{
            display: "flex",
            flexWrap: "wrap",
            alignItems: "center",
            gap: "6px",
            fontSize: "var(--type-label, 11px)",
            color: "var(--kitty-faint)",
          }}
        >
          <span>Reads as</span>
          {previewChips.map((c, i) => (
            <span
              key={i}
              className={isPhone ? "kitty-hl" : undefined}
              style={{
                padding: "1px 6px",
                borderRadius: "4px",
                border: isPhone ? "none" : "1px dashed var(--kitty-border)",
                fontWeight: isPhone ? 700 : 500,
              }}
            >
              {filterChipLabel(c, members, callerMemberId, baseCurrency)}
            </span>
          ))}
        </div>
      )}

      <div className="kitty-chip-row">
        {chips.map((c, i) => (
          <button
            key={i}
            type="button"
            aria-pressed="true"
            aria-label={`Remove ${filterChipLabel(c, members, callerMemberId, baseCurrency)}`}
            onClick={() => setChips((prev) => prev.filter((_, idx) => idx !== i))}
            className="kitty-pill"
            style={{ fontSize: "var(--type-label, 11.5px)" }}
          >
            <span>{filterChipLabel(c, members, callerMemberId, baseCurrency)}</span>
            <CloseIcon size={11} />
          </button>
        ))}
        {chips.length > 0 && (
          <button
            type="button"
            className="kitty-pill"
            style={{ border: 0, fontSize: "var(--type-label, 11.5px)" }}
            onClick={() => {
              setChips([]);
              setQueryText("");
            }}
          >
            Clear all
          </button>
        )}
        {quickDefs.map((q) => {
          const on = chips.some((c) => JSON.stringify(c) === JSON.stringify(q.chip));
          return (
            <button
              key={q.label}
              type="button"
              aria-pressed={on}
              onClick={() => toggleQuickChip(q.chip)}
              className="kitty-pill"
              style={{ fontSize: "var(--type-label, 11.5px)" }}
            >
              {q.label}
            </button>
          );
        })}
      </div>
    </div>
  );

  const toggleSort = (key: LedgerSortKey) => {
    setSort((prev) =>
      prev.key === key
        ? { key, dir: prev.dir === -1 ? 1 : -1 }
        : { key, dir: key === "date" || key === "amount" ? -1 : 1 },
    );
  };

  const renderLedgerList = (isPhone: boolean) => (
    <div style={{ marginTop: "10px" }}>
      {!isPhone && (
        <div
          role="table"
          aria-label="Ledger"
          style={{
            border: "1px solid var(--kitty-hairline)",
            borderRadius: "var(--radius, 8px)",
            overflow: "hidden",
          }}
        >
          <div
            role="row"
            className="kitty-ledger-grid"
            style={{
              background: "var(--kitty-hover)",
              borderBottom: "1px solid var(--kitty-hairline)",
              fontSize: "var(--type-label, 11px)",
              fontWeight: 500,
              color: "var(--kitty-faint)",
            }}
          >
            {(
              [
                ["date", "Date"],
                ["description", "Description"],
                ["payer", "Paid by"],
                [null, "Split"],
                ["category", "Category"],
                ["amount", "Amount"],
              ] as const
            ).map(([k, label]) => (
              <span
                key={label}
                role="columnheader"
                style={{
                  padding: "6px 8px",
                  textAlign: k === "amount" ? "right" : "left",
                }}
              >
                {k ? (
                  <button
                    type="button"
                    onClick={() => toggleSort(k)}
                    style={{
                      border: 0,
                      background: "transparent",
                      padding: 0,
                      fontWeight: sort.key === k ? 600 : 500,
                      color: sort.key === k ? "var(--foreground)" : "inherit",
                    }}
                  >
                    {label}
                    {sort.key === k ? (sort.dir < 0 ? " ↓" : " ↑") : ""}
                  </button>
                ) : (
                  label
                )}
              </span>
            ))}
          </div>

          {filteredRows.length === 0 ? (
            <div style={{ padding: "20px", textAlign: "center", fontSize: "var(--type-ui, 13px)", color: "var(--kitty-muted)" }}>
              {expenses.length === 0
                ? "No expenses logged yet. Open the Kitty dock to add one."
                : "Nothing matches these filters."}
            </div>
          ) : sort.key === "date" ? (
            dayGroups.map((dg) => (
              <div key={dg.day}>
                <div
                  style={{
                    display: "flex",
                    justifyContent: "space-between",
                    padding: "8px 8px 3px",
                    fontSize: "var(--type-label, 11px)",
                    color: "var(--kitty-faint)",
                    borderBottom: "1px solid var(--kitty-hairline)",
                  }}
                >
                  <span style={{ fontWeight: 500 }}>{dg.day === today ? `${dg.day} · today` : dg.day}</span>
                  <span className="kitty-num">
                    {formatMinor(dg.spendingTotal, baseCurrency)} · {dg.expenses.length}{" "}
                    {dg.expenses.length === 1 ? "item" : "items"}
                  </span>
                </div>
                {dg.expenses.map((e) => (
                  <div
                    key={e.id}
                    role="row"
                    className="kitty-ledger-grid kitty-lrow"
                    style={{ opacity: e.voided ? 0.6 : 1, cursor: "pointer" }}
                    onClick={() => setSelectedExpId(e.id)}
                  >
                    <span role="cell" className="kitty-num" style={{ padding: "6px 8px", fontSize: "var(--type-meta, 12px)", color: "var(--kitty-faint)" }}>
                      {e.date.slice(5, 10)}
                    </span>
                    <span role="cell" style={{ padding: "6px 8px", display: "flex", alignItems: "center", gap: "6px", minWidth: 0 }}>
                      <button
                        type="button"
                        onClick={(ev) => {
                          ev.stopPropagation();
                          setSelectedExpId(e.id);
                        }}
                        style={{
                          border: 0,
                          background: "transparent",
                          padding: 0,
                          textAlign: "left",
                          overflow: "hidden",
                          textOverflow: "ellipsis",
                          whiteSpace: "nowrap",
                          textDecoration: e.voided ? "line-through" : "none",
                        }}
                      >
                        {e.description}
                      </button>
                      {e.receipt && <ReceiptIcon size={12} color="var(--kitty-faint)" />}
                      {e.edits.length > 0 && !e.voided && (
                        <span style={{ fontSize: "10px", color: "var(--kitty-faint)" }}>edited</span>
                      )}
                      {e.voided && (
                        <span style={{ fontSize: "10px", color: "var(--kitty-neg)" }}>voided</span>
                      )}
                    </span>
                    <span role="cell" style={{ padding: "7px 8px", fontSize: "var(--type-meta, 12px)", color: "var(--kitty-muted)" }}>
                      {nameOf(e.payerId)}
                    </span>
                    <span
                      role="cell"
                      title={renderSplitTitle(e)}
                      style={{
                        padding: "7px 8px",
                        fontSize: "var(--type-meta, 12px)",
                        color: "var(--kitty-faint)",
                        overflow: "hidden",
                        textOverflow: "ellipsis",
                        whiteSpace: "nowrap",
                      }}
                    >
                      {renderSplitSummary(e, true)}
                    </span>
                    <span role="cell" style={{ padding: "7px 8px" }}>
                      <span style={tagChipStyle(CATEGORY_COLORS[e.category] ?? CATEGORY_COLORS.Other)}>
                        #{e.category.toLowerCase()}
                      </span>
                    </span>
                    <span
                      role="cell"
                      className="kitty-num"
                      style={{
                        padding: "7px 8px",
                        textAlign: "right",
                        display: "flex",
                        flexDirection: "column",
                        alignItems: "flex-end",
                        lineHeight: 1.25,
                      }}
                    >
                      <span
                        style={{
                          fontWeight: e.kind === "transfer" ? 400 : 500,
                          color: e.kind === "transfer" ? "var(--kitty-muted)" : "var(--foreground)",
                          textDecoration: e.voided ? "line-through" : "none",
                        }}
                      >
                        {formatMinor(e.amount, baseCurrency)}
                      </span>
                      {e.origCurrency !== baseCurrency && (
                        <span style={{ fontSize: "10.5px", color: "var(--kitty-faint)" }}>
                          {formatMinor(e.origAmount, e.origCurrency)}
                        </span>
                      )}
                    </span>
                  </div>
                ))}
              </div>
            ))
          ) : (
            filteredRows.map((e) => (
              <div
                key={e.id}
                role="row"
                className="kitty-ledger-grid kitty-lrow"
                style={{ opacity: e.voided ? 0.6 : 1, cursor: "pointer" }}
                onClick={() => setSelectedExpId(e.id)}
              >
                <span role="cell" className="kitty-num" style={{ padding: "7px 8px", fontSize: "var(--type-meta, 12px)", color: "var(--kitty-faint)" }}>
                  {e.date.slice(5, 10)}
                </span>
                <span role="cell" style={{ padding: "7px 8px", display: "flex", alignItems: "center", gap: "6px", minWidth: 0 }}>
                  <button
                    type="button"
                    onClick={(ev) => {
                      ev.stopPropagation();
                      setSelectedExpId(e.id);
                    }}
                    style={{
                      border: 0,
                      background: "transparent",
                      padding: 0,
                      textAlign: "left",
                      overflow: "hidden",
                      textOverflow: "ellipsis",
                      whiteSpace: "nowrap",
                      textDecoration: e.voided ? "line-through" : "none",
                    }}
                  >
                    {e.description}
                  </button>
                  {e.receipt && <ReceiptIcon size={12} color="var(--kitty-faint)" />}
                  {e.edits.length > 0 && !e.voided && (
                    <span style={{ fontSize: "10px", color: "var(--kitty-faint)" }}>edited</span>
                  )}
                  {e.voided && (
                    <span style={{ fontSize: "10px", color: "var(--kitty-neg)" }}>voided</span>
                  )}
                </span>
                <span role="cell" style={{ padding: "7px 8px", fontSize: "var(--type-meta, 12px)", color: "var(--kitty-muted)" }}>
                  {nameOf(e.payerId)}
                </span>
                <span
                  role="cell"
                  title={renderSplitTitle(e)}
                  style={{
                    padding: "7px 8px",
                    fontSize: "var(--type-meta, 12px)",
                    color: "var(--kitty-faint)",
                    overflow: "hidden",
                    textOverflow: "ellipsis",
                    whiteSpace: "nowrap",
                  }}
                >
                  {renderSplitSummary(e, true)}
                </span>
                <span role="cell" style={{ padding: "7px 8px" }}>
                  <span style={tagChipStyle(CATEGORY_COLORS[e.category] ?? CATEGORY_COLORS.Other)}>
                    #{e.category.toLowerCase()}
                  </span>
                </span>
                <span
                  role="cell"
                  className="kitty-num"
                  style={{
                    padding: "7px 8px",
                    textAlign: "right",
                    display: "flex",
                    flexDirection: "column",
                    alignItems: "flex-end",
                    lineHeight: 1.25,
                  }}
                >
                  <span
                    style={{
                      fontWeight: e.kind === "transfer" ? 400 : 500,
                      color: e.kind === "transfer" ? "var(--kitty-muted)" : "var(--foreground)",
                      textDecoration: e.voided ? "line-through" : "none",
                    }}
                  >
                    {formatMinor(e.amount, baseCurrency)}
                  </span>
                  {e.origCurrency !== baseCurrency && (
                    <span style={{ fontSize: "10.5px", color: "var(--kitty-faint)" }}>
                      {formatMinor(e.origAmount, e.origCurrency)}
                    </span>
                  )}
                </span>
              </div>
            ))
          )}

          {/* Footer */}
          <div
            className="kitty-num"
            style={{
              display: "flex",
              justifyContent: "space-between",
              flexWrap: "wrap",
              gap: "8px",
              padding: "8px 10px",
              background: "var(--kitty-hover)",
              fontSize: "var(--type-label, 11px)",
              color: "var(--kitty-muted)",
            }}
          >
            <span>
              {summary.count} {summary.count === 1 ? "entry" : "entries"}
              {summary.voidedCount > 0 ? ` · ${summary.voidedCount} voided` : ""}
              {summary.transferCount > 0 ? ` · ${summary.transferCount} settle-up` : ""}
            </span>
            <span style={{ fontWeight: 600, color: "var(--foreground)" }}>
              {formatMinor(summary.totalSpending, baseCurrency)} spent
              {callerMemberId !== null
                ? ` · your share ${formatMinor(summary.yourShare, baseCurrency)}`
                : ""}
            </span>
          </div>
        </div>
      )}

      {/* Phone-width Look A pocket-ledger rows */}
      {isPhone && (
        <div style={{ display: "flex", flexDirection: "column" }}>
          <div
            className="kitty-phone-mono"
            style={{
              display: "flex",
              justifyContent: "space-between",
              alignItems: "center",
              gap: "8px",
              padding: "8px 0",
              fontSize: "12px",
              color: "var(--kitty-muted)",
              borderBottom: "1px solid var(--kitty-hairline)",
            }}
          >
            <span>
              <strong style={{ color: "var(--foreground)" }}>{summary.count}</strong> ·{" "}
              {formatMinor(summary.totalSpending, baseCurrency)}
              {callerMemberId !== null ? ` (you: ${formatMinor(summary.yourShare, baseCurrency)})` : ""}
            </span>
            <button
              type="button"
              className="kitty-pill"
              onClick={() => {
                const order: LedgerSortKey[] = ["date", "amount", "payer"];
                const next = order[(order.indexOf(sort.key) + 1) % order.length] ?? "date";
                toggleSort(next);
              }}
            >
              Sort: {sort.key} ⇅
            </button>
          </div>
          {dayGroups.map((dg) => (
            <div key={dg.day}>
              <div
                style={{
                  display: "flex",
                  justifyContent: "space-between",
                  padding: "14px 0 5px",
                  borderBottom: "1px solid var(--kitty-rule)",
                  fontSize: "12px",
                  fontWeight: 600,
                  color: "var(--kitty-muted)",
                }}
              >
                <span>{dg.day === today ? `${dg.day} · today` : dg.day}</span>
                <span className="kitty-phone-mono">{formatMinor(dg.spendingTotal, baseCurrency)}</span>
              </div>
              {dg.expenses.map((e) => (
                <button
                  key={e.id}
                  type="button"
                  onClick={() => setSelectedExpId(e.id)}
                  style={{
                    width: "100%",
                    display: "flex",
                    justifyContent: "space-between",
                    alignItems: "flex-start",
                    gap: "10px",
                    padding: "10px 0",
                    minHeight: "48px",
                    border: 0,
                    borderBottom: "1px solid var(--kitty-hairline)",
                    background: "transparent",
                    textAlign: "left",
                    opacity: e.voided ? 0.55 : 1,
                  }}
                >
                  <span style={{ flex: 1, minWidth: 0 }}>
                    <span
                      style={{
                        display: "flex",
                        alignItems: "center",
                        gap: "6px",
                        fontWeight: 600,
                        fontSize: "14.5px",
                        lineHeight: 1.35,
                        textDecoration: e.voided ? "line-through" : "none",
                      }}
                    >
                      <span style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                        {e.description}
                      </span>
                      {e.edits.length > 0 && !e.voided && (
                        <span style={{ fontSize: "10px", fontWeight: 500, color: "var(--kitty-faint)", flex: "none" }}>
                          edited
                        </span>
                      )}
                      {e.voided && (
                        <span style={{ fontSize: "10px", fontWeight: 500, color: "var(--kitty-neg)", flex: "none" }}>
                          voided
                        </span>
                      )}
                    </span>
                    <span
                      style={{
                        display: "flex",
                        alignItems: "center",
                        gap: "5px",
                        flexWrap: "wrap",
                        marginTop: "2px",
                        fontSize: "12px",
                        color: "var(--kitty-muted)",
                      }}
                    >
                      <span>{nameOf(e.payerId)}</span>
                      <span style={{ opacity: 0.45 }}>·</span>
                      <span>{renderSplitSummary(e)}</span>
                      <span style={{ opacity: 0.45 }}>·</span>
                      <span
                        style={{
                          color: `color-mix(in oklab, ${CATEGORY_COLORS[e.category] ?? CATEGORY_COLORS.Other}, var(--foreground) 40%)`,
                        }}
                      >
                        #{e.category.toLowerCase()}
                      </span>
                    </span>
                  </span>
                  <span
                    className="kitty-phone-mono"
                    style={{
                      display: "flex",
                      flexDirection: "column",
                      alignItems: "flex-end",
                      flex: "none",
                      lineHeight: 1.3,
                    }}
                  >
                    <span
                      style={{
                        fontWeight: e.kind === "transfer" ? 500 : 600,
                        fontSize: "14.5px",
                        color: e.kind === "transfer" ? "var(--kitty-muted)" : "var(--foreground)",
                        textDecoration: e.voided ? "line-through" : "none",
                      }}
                    >
                      {formatMinor(e.amount, baseCurrency)}
                    </span>
                    {e.origCurrency !== baseCurrency && (
                      <span style={{ fontSize: "11px", color: "var(--kitty-faint)" }}>
                        {formatMinor(e.origAmount, e.origCurrency)}
                      </span>
                    )}
                  </span>
                </button>
              ))}
            </div>
          ))}
        </div>
      )}
    </div>
  );

  const renderMembersInline = (compact = false) =>
    members.length === 0 ? (
      "None yet"
    ) : (
      <span
        style={{
          display: "inline-flex",
          flexWrap: "wrap",
          alignItems: "center",
          gap: "4px",
        }}
      >
        {members.map((m, idx) => (
          <span key={m.id} style={{ display: "inline-flex", alignItems: "center" }}>
            <span>{m.name}</span>
            {m.id === claimedSelfMemberId && (
              <>
                <span style={{ marginLeft: "4px", fontSize: "var(--type-label, 11px)", color: "var(--kitty-faint)" }}>
                  (you)
                </span>
                <button
                  type="button"
                  className="kitty-pill"
                  disabled={claiming}
                  style={
                    compact
                      ? { marginLeft: "4px", minHeight: "24px", padding: "1px 7px", fontSize: "11px" }
                      : { marginLeft: "4px", padding: "1px 7px", fontSize: "var(--type-label, 11px)" }
                  }
                  onClick={() => void handleUnclaim(m.id)}
                >
                  Not me
                </button>
              </>
            )}
            {idx < members.length - 1 ? <span style={{ color: "var(--kitty-faint)" }}>,</span> : null}
          </span>
        ))}
      </span>
    );

  const renderClaimLine = (isPhone: boolean) =>
    !showClaimLine ? null : (
      <div
        role="region"
        aria-label="Which one is you?"
        style={{
          display: "flex",
          flexWrap: isPhone ? "nowrap" : "wrap",
          alignItems: "center",
          gap: "6px",
          padding: isPhone ? "8px 16px" : "8px 0",
          borderTop: isPhone ? "none" : "1px solid var(--kitty-hairline)",
          borderBottom: isPhone ? "1px solid var(--kitty-hairline)" : "none",
          marginTop: isPhone ? 0 : "10px",
        }}
      >
        <span
          style={{
            fontSize: "var(--type-meta, 12px)",
            color: "var(--kitty-muted)",
            whiteSpace: "nowrap",
            flex: "none",
          }}
        >
          Which one is you?
        </span>
        <div className="kitty-chip-row" style={{ flex: 1, minWidth: 0 }}>
          {unclaimedMembers.map((m) => (
            <button
              key={m.id}
              type="button"
              className="kitty-pill"
              disabled={claiming}
              onClick={() => void handleClaim(m.id)}
            >
              {m.name}
            </button>
          ))}
          <button
            type="button"
            className="kitty-pill"
            disabled={claiming}
            style={{ borderStyle: "dashed" }}
            onClick={() => void handleClaim()}
          >
            Someone new
          </button>
        </div>
      </div>
    );

  const headline =
    myBalance > 0
      ? `You’re owed ${formatMinor(myBalance, baseCurrency)}`
      : myBalance < 0
        ? `You owe ${formatMinor(-myBalance, baseCurrency)}`
        : "You’re square";

  return (
    <div
      className="kitty-root"
      data-placement={host.placement}
      style={
        isPage
          ? {
              height: "100%",
              minHeight: 0,
              display: "flex",
              flexDirection: "column",
              overflow: "hidden",
              position: "relative",
            }
          : { minHeight: "100%", position: "relative" }
      }
    >
      <style>{KITTY_STYLESHEET}</style>

      {/* Desktop Look B */}
      <div ref={desktopScrollRef} className="kitty-desktop-only" data-kitty-scroll="desktop">
        {selectedExpense !== null ? (
          renderExpenseDetail(selectedExpense, false)
        ) : (
          <div style={{ maxWidth: "820px", margin: "0 auto", padding: "24px 28px 96px" }}>
            <header style={{ display: "flex", flexDirection: "column", gap: "6px" }}>
              <h1 style={{ margin: 0, fontSize: "var(--type-title, 20px)", fontWeight: 600 }}>
                {group.name}
              </h1>
              <div style={{ display: "flex", alignItems: "center", gap: "8px", flexWrap: "wrap" }}>
                {typeof NodeTags === "function" ? (
                  <NodeTags nodeId={group.id} />
                ) : (
                  <span style={tagChipStyle("#eab308")}>
                    <span style={{ opacity: 0.6 }}>#</span>kitty-group
                  </span>
                )}
                {group.dates && (
                  <span style={{ fontSize: "var(--type-meta, 12px)", color: "var(--kitty-muted)" }}>
                    {group.dates}
                  </span>
                )}
              </div>
            </header>

            <div style={{ marginTop: "16px", display: "flex", flexDirection: "column" }}>
              <div className="kitty-frow" style={{ gap: "8px" }}>
                <UsersIcon size={13} color="var(--kitty-faint)" />
                <span style={{ width: "104px", fontSize: "var(--type-ui, 13px)", color: "var(--kitty-muted)" }}>
                  Members
                </span>
                <span style={{ fontSize: "var(--type-ui, 13px)" }}>{renderMembersInline(false)}</span>
                {addingMember ? (
                  <span style={{ display: "inline-flex", gap: "4px", marginLeft: "8px" }}>
                    <input
                      aria-label="New member name"
                      value={newMemberName}
                      onChange={(ev) => setNewMemberName(ev.target.value)}
                      onKeyDown={(ev) => {
                        if (ev.key === "Enter") void handleAddMember();
                        if (ev.key === "Escape") setAddingMember(false);
                      }}
                      placeholder="Name…"
                      style={{
                        width: "110px",
                        border: "1px solid var(--kitty-border)",
                        borderRadius: "4px",
                        padding: "2px 6px",
                        fontSize: "var(--type-meta, 12px)",
                      }}
                    />
                    <button type="button" className="kitty-btn-primary" onClick={() => void handleAddMember()}>
                      Add
                    </button>
                    <button
                      type="button"
                      className="kitty-btn"
                      onClick={() => {
                        setAddingMember(false);
                        setNewMemberName("");
                      }}
                    >
                      Cancel
                    </button>
                  </span>
                ) : (
                  <button
                    type="button"
                    className="kitty-btn"
                    style={{ marginLeft: "8px", padding: "2px 7px", fontSize: "11px" }}
                    onClick={() => setAddingMember(true)}
                  >
                    + Member
                  </button>
                )}
              </div>
              <div className="kitty-frow" style={{ gap: "8px" }}>
                <CurrencyIcon size={13} color="var(--kitty-faint)" />
                <span style={{ width: "104px", fontSize: "var(--type-ui, 13px)", color: "var(--kitty-muted)" }}>
                  Currency
                </span>
                <span style={{ fontSize: "var(--type-ui, 13px)" }}>{baseCurrency}</span>
              </div>
              <div className="kitty-frow" style={{ gap: "8px" }}>
                <ReceiptIcon size={13} color="var(--kitty-faint)" />
                <span style={{ width: "104px", fontSize: "var(--type-ui, 13px)", color: "var(--kitty-muted)" }}>
                  Spent
                </span>
                <span className="kitty-num" style={{ fontSize: "var(--type-ui, 13px)" }}>
                  {formatMinor(totalSpent, baseCurrency)}{" "}
                  <span style={{ color: "var(--kitty-faint)" }}>
                    · {activeSpending.length} expenses
                    {members.length > 0
                      ? ` · ${formatMinor(Math.round(totalSpent / members.length), baseCurrency)} a head`
                      : ""}
                  </span>
                </span>
              </div>
              {callerMemberId !== null && (
                <div className="kitty-frow" style={{ gap: "8px" }}>
                  <UserIcon size={13} color="var(--kitty-faint)" />
                  <span style={{ width: "104px", fontSize: "var(--type-ui, 13px)", color: "var(--kitty-muted)" }}>
                    You
                  </span>
                  <span
                    className="kitty-num"
                    style={{
                      fontSize: "var(--type-ui, 13px)",
                      fontWeight: 500,
                      color:
                        myBalance > 0
                          ? "var(--kitty-pos)"
                          : myBalance < 0
                            ? "var(--kitty-neg)"
                            : "var(--foreground)",
                    }}
                  >
                    {headline}
                  </span>
                </div>
              )}
            </div>

            {renderClaimLine(false)}

            <div style={{ marginTop: "24px" }}>{renderBalancesAndSettle(false)}</div>

            <section aria-label="Ledger" style={{ marginTop: "28px" }}>
              <h2
                style={{
                  margin: "0 0 8px",
                  fontSize: "var(--type-meta, 12px)",
                  fontWeight: 500,
                  textTransform: "uppercase",
                  color: "var(--kitty-faint)",
                }}
              >
                Ledger ({expenses.length})
              </h2>
              {renderSearchAndFilters(false)}
              {renderLedgerList(false)}
            </section>
          </div>
        )}
      </div>

      {/* Phone Look A (<= 720px, works down to 360px) */}
      <div
        className="kitty-phone-only"
        style={{
          flex: 1,
          minHeight: 0,
          height: isPage ? "100%" : "auto",
          flexDirection: "column",
          maxWidth: "100%",
          overflow: isPage ? "hidden" : "visible",
        }}
      >
        <header
          style={{
            flex: "none",
            padding: "14px 16px 0",
            borderBottom: "1px solid var(--kitty-border)",
            background: "var(--background)",
          }}
        >
          <div style={{ display: "flex", justifyContent: "space-between", alignItems: "flex-end", gap: "8px" }}>
            <div style={{ minWidth: 0 }}>
              <h1 style={{ margin: 0, fontSize: "21px", fontWeight: 700, letterSpacing: "-0.02em", lineHeight: 1.15 }}>
                {group.name}
              </h1>
              <div style={{ fontSize: "12px", color: "var(--kitty-muted)", marginTop: "3px" }}>
                {renderMembersInline(true)}
              </div>
            </div>
            {callerMemberId !== null && (
              <div style={{ textAlign: "right", flex: "none" }}>
                <div style={{ fontSize: "11.5px", color: "var(--kitty-muted)" }}>
                  {myBalance > 0 ? "You’re owed" : myBalance < 0 ? "You owe" : "Square"}
                </div>
                <div
                  className="kitty-phone-mono"
                  style={{
                    fontSize: "19px",
                    fontWeight: 600,
                    color:
                      myBalance < 0
                        ? "var(--kitty-neg)"
                        : myBalance > 0
                          ? "var(--kitty-pos)"
                          : "var(--foreground)",
                  }}
                >
                  {formatMinor(myBalance, baseCurrency, { brackets: true })}
                </div>
              </div>
            )}
          </div>

          <nav aria-label="Kitty sections" style={{ display: "flex", gap: "20px", marginTop: "8px" }}>
            {(
              [
                ["chat", "Chat"],
                ["ledger", "Ledger"],
                ["balances", "Balances"],
              ] as const
            ).map(([tab, label]) => (
              <button
                key={tab}
                type="button"
                className="kitty-phone-tab"
                aria-pressed={phoneTab === tab}
                onClick={() => setPhoneTab(tab)}
                style={{
                  border: 0,
                  borderBottom: phoneTab === tab ? "2px solid var(--foreground)" : "2px solid transparent",
                  background: "transparent",
                  padding: "0 2px",
                  fontWeight: phoneTab === tab ? 700 : 500,
                  fontSize: "14px",
                  color: phoneTab === tab ? "var(--foreground)" : "var(--kitty-muted)",
                }}
              >
                {label}
              </button>
            ))}
          </nav>
        </header>

        {renderClaimLine(true)}

        <div style={{ flex: 1, minHeight: 0, display: "flex", flexDirection: "column", overflow: "hidden" }}>
          {phoneTab === "chat" && (
            <KittyChatPanel
              group={group}
              members={members}
              scopedExpense={selectedExpense}
              aiAvailable={aiAvailable}
              onMutated={refresh}
              onToast={showToast}
              phoneMode
            />
          )}
          {phoneTab === "ledger" && (
            <div
              data-kitty-scroll="phone-ledger"
              style={{
                flex: 1,
                minHeight: 0,
                overflowY: "auto",
                overflowX: "hidden",
                WebkitOverflowScrolling: "touch",
                padding: "12px 14px 96px",
              }}
            >
              {renderSearchAndFilters(true)}
              {renderLedgerList(true)}
            </div>
          )}
          {phoneTab === "balances" && (
            <div
              data-kitty-scroll="phone-balances"
              style={{
                flex: 1,
                minHeight: 0,
                overflowY: "auto",
                overflowX: "hidden",
                WebkitOverflowScrolling: "touch",
                padding: "16px 14px 96px",
              }}
            >
              {renderBalancesAndSettle(true)}
            </div>
          )}
        </div>

        {selectedExpense !== null && renderExpenseDetail(selectedExpense, true)}
      </div>

      {toast && (
        <div
          role="status"
          style={{
            position: "fixed",
            bottom: "16px",
            right: "16px",
            maxWidth: "340px",
            zIndex: 80,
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
    </div>
  );
}
