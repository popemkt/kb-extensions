import { useEffect, useRef, useState } from "react";
import type { NodeId } from "kb-ext-sdk";
import { invokeAction } from "kb-ext-sdk/page";
import { WHO_MESSAGE } from "../identity.ts";
import { undoLatest, useDropWhenYouChange } from "./hooks.ts";
import {
  computeWeightedShares,
  convertMinorUnits,
  formatMinor,
  fromMinorUnits,
  toMinorUnits,
} from "../money.ts";
import {
  KITTY_CATEGORIES,
  type EditProposal,
  type ExpenseCategory,
  type ExpenseDraft,
  type KittyExpense,
  type KittyGroup,
  type KittyMember,
  type SplitMode,
} from "../schema.ts";
import { CameraIcon, CheckIcon, SendIcon, SparkIcon } from "./icons.tsx";
import { CATEGORY_COLORS, tagChipStyle } from "./styles.ts";

interface FeedMessage {
  readonly id: string;
  readonly kind: "user" | "agent" | "note" | "tool";
  readonly text: string;
  readonly scope?: string;
  readonly who?: true;
}

export function ClaimLine({ members, claiming, onClaim, variant = "desktop" }: {
  readonly members: readonly KittyMember[];
  readonly claiming: boolean;
  readonly onClaim: (memberId?: NodeId) => void;
  readonly variant?: "desktop" | "phone" | "chat";
}) {
  const isPhone = variant === "phone";
  return (
    <div role="region" aria-label="Which one is you?" style={{
      display: "flex", flexWrap: isPhone ? "nowrap" : "wrap", alignItems: "center", gap: "6px",
      padding: isPhone ? "8px 16px" : variant === "chat" ? "6px 0 0" : "8px 0",
      borderTop: variant === "desktop" ? "1px solid var(--kitty-hairline)" : "none",
      borderBottom: isPhone ? "1px solid var(--kitty-hairline)" : "none", marginTop: variant === "desktop" ? "10px" : 0,
    }}>
      {variant !== "chat" && <span style={{ fontSize: "var(--type-meta, 12px)", color: "var(--kitty-muted)", whiteSpace: "nowrap", flex: "none" }}>Which one is you?</span>}
      <div className="kitty-chip-row" style={{ flex: 1, minWidth: 0 }}>
        {members.filter((m) => m.personId === null).map((m) => <button key={m.id} type="button" className="kitty-pill" disabled={claiming} onClick={() => onClaim(m.id)}>{m.name}</button>)}
        <button type="button" className="kitty-pill" disabled={claiming} style={{ borderStyle: "dashed" }} onClick={() => onClaim()}>Someone new</button>
      </div>
    </div>
  );
}

export type DraftOut = { readonly kind?: string; readonly draft?: ExpenseDraft; readonly question?: string; readonly message?: string; readonly proposal?: EditProposal; readonly partialDraft?: ExpenseDraft | null };

export interface KittyChatPanelProps {
  readonly group: KittyGroup;
  readonly members: readonly KittyMember[];
  readonly callerMemberId: NodeId | null;
  readonly scopedExpense: KittyExpense | null;
  readonly aiAvailable: boolean | null;
  readonly onMutated: () => void;
  readonly onToast?: (text: string, undoLabel?: string, onUndo?: () => void) => void;
  readonly phoneMode?: boolean;
  readonly showClaimLine?: boolean;
  readonly claiming?: boolean;
  readonly onClaim?: ((memberId?: NodeId) => void) | undefined;
}

function isQuestionText(t: string): boolean {
  return /\?\s*$/.test(t) || /^(who|how|what|show|which|when|where)\b/i.test(t);
}

function readFileAsBase64(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(new Error("Could not read image file"));
    reader.onload = () => {
      const result = typeof reader.result === "string" ? reader.result : "";
      const comma = result.indexOf(",");
      resolve(comma >= 0 ? result.slice(comma + 1) : result);
    };
    reader.readAsDataURL(file);
  });
}

export function KittyChatPanel({
  group,
  members,
  callerMemberId,
  scopedExpense,
  aiAvailable,
  onMutated,
  onToast,
  phoneMode = false,
  showClaimLine = false,
  claiming = false,
  onClaim,
}: KittyChatPanelProps) {
  const [feed, setFeed] = useState<readonly FeedMessage[]>([
    {
      id: "welcome",
      kind: "agent",
      text: "Tell me what happened and I’ll draft it, scan a receipt, or answer a question about the ledger.",
    },
  ]);
  const [input, setInput] = useState("");
  const [busyLabel, setBusyLabel] = useState<string | null>(null);
  const [draft, setDraft] = useState<ExpenseDraft | null>(null);
  const [pendingQuestion, setPendingQuestion] = useState<{
    readonly question: string;
    readonly partialDraft: ExpenseDraft | null;
    readonly originalText: string;
  } | null>(null);
  const [proposal, setProposal] = useState<EditProposal | null>(null);
  const [editingAmt, setEditingAmt] = useState(false);
  const [amtInput, setAmtInput] = useState("");
  const [fxRateInput, setFxRateInput] = useState("");
  const [fxDateInput, setFxDateInput] = useState("");

  const feedRef = useRef<HTMLDivElement | null>(null);
  const fileRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    if (feedRef.current) {
      feedRef.current.scrollTop = feedRef.current.scrollHeight;
    }
  }, [feed, draft, proposal, busyLabel, pendingQuestion]);

  useEffect(() => {
    if (draft !== null) {
      setFxRateInput(String(draft.fxRate));
      setFxDateInput(draft.fxDate);
    }
  }, [draft?.origCurrency, draft?.origAmount]);

  const nameOf = (id: NodeId) => members.find((m) => m.id === id)?.name ?? id;

  const pushMsg = (...msgs: Omit<FeedMessage, "id">[]) => {
    setFeed((prev) => [
      ...prev,
      ...msgs.map((m, idx) => ({ ...m, id: `${Date.now()}-${idx}-${Math.random()}` })),
    ]);
  };
  const showWho = (text?: string, restoreText?: string) => {
    pushMsg({ kind: "agent", text: text ?? WHO_MESSAGE, who: true });
    if (restoreText !== undefined) setInput(restoreText);
  };

  const draftText = useRef(""); // what the open question or draft was read from
  useDropWhenYouChange(callerMemberId, Boolean(draft ?? proposal ?? pendingQuestion), busyLabel !== null, () => {
    const text = (draft ?? pendingQuestion) ? draftText.current : (proposal?.prompt ?? "");
    setDraft(null);
    setProposal(null);
    setPendingQuestion(null);
    setInput((cur) => (cur.trim() ? cur : text));
    pushMsg({ kind: "note", text: "You are not the same member any more, so nothing was saved. Send it again." });
  });

  const updateDraft = (updater: (cur: ExpenseDraft) => ExpenseDraft) => {
    setDraft((cur) => (cur === null ? null : updater(cur)));
  };

  const handleSubmit = async (overrideText?: string) => {
    const raw = (overrideText ?? input).trim();
    if (!raw || busyLabel !== null) return;
    if (overrideText === undefined) setInput("");

    pushMsg({
      kind: "user",
      text: raw,
      ...(scopedExpense ? { scope: `on ${scopedExpense.description}` } : {}),
    });

    // 1. Answering Kitty's single clarifying question
    if (pendingQuestion !== null) {
      setBusyLabel(aiAvailable ? "reading…" : "drafting…");
      const receipt = await invokeAction("ext.kitty.draft", {
        groupId: group.id,
        text: pendingQuestion.originalText,
        clarification: raw,
        ...(pendingQuestion.partialDraft ? { previousDraft: pendingQuestion.partialDraft } : {}),
      });
      setBusyLabel(null);
      const out = receipt.status === "succeeded" ? (receipt.output as DraftOut) : null;
      if (out?.kind === "who") return showWho(out.message, raw); // the question stays open
      setPendingQuestion(null);
      if (receipt.status !== "succeeded") return pushMsg({ kind: "agent", text: receipt.message });
      if (out?.draft) {
        setDraft(out.draft);
      } else {
        pushMsg({ kind: "agent", text: "Could not draft from that. Try naming the amount and item." });
      }
      return;
    }

    // 2. Ask the ledger
    if (isQuestionText(raw)) {
      setBusyLabel("checking ledger…");
      const receipt = await invokeAction("ext.kitty.ask", {
        groupId: group.id,
        question: raw,
        ...(scopedExpense ? { expenseId: scopedExpense.id } : {}),
      });
      setBusyLabel(null);
      if (receipt.status !== "succeeded") {
        pushMsg({ kind: "agent", text: receipt.message });
        return;
      }
      const out = receipt.output as { readonly kind?: string; readonly answer?: string };
      if (out.kind === "who") return showWho(out.answer, raw);
      pushMsg({ kind: "agent", text: out.answer ?? "Done." });
      return;
    }

    // 3. Scoped edit proposal
    if (scopedExpense !== null) {
      setBusyLabel(aiAvailable ? "reading…" : "checking…");
      const receipt = await invokeAction("ext.kitty.draft", {
        groupId: group.id,
        expenseId: scopedExpense.id,
        text: raw,
      });
      setBusyLabel(null);
      if (receipt.status !== "succeeded") {
        pushMsg({ kind: "agent", text: receipt.message });
        return;
      }
      const out = receipt.output as DraftOut;
      if (out.kind === "who") return showWho(out.message, raw);
      if (out.kind === "edit-proposal" && out.proposal) {
        setProposal(out.proposal);
        pushMsg({ kind: "agent", text: "Here is the proposed change. Nothing is saved until you apply it." });
      } else {
        pushMsg({ kind: "agent", text: out.message ?? "Could not turn that into an edit." });
      }
      return;
    }

    // 4. Draft a new expense (rules first, AI fallback)
    setBusyLabel(aiAvailable ? "reading…" : "drafting…");
    const receipt = await invokeAction("ext.kitty.draft", { groupId: group.id, text: raw, via: "chat" });
    setBusyLabel(null);
    if (receipt.status !== "succeeded") return pushMsg({ kind: "agent", text: receipt.message });
    const out = receipt.output as DraftOut;
    if (out.kind === "who") return showWho(out.message, raw);
    draftText.current = raw;
    if (out.kind === "question" && out.question) {
      setPendingQuestion({ question: out.question, partialDraft: out.partialDraft ?? null, originalText: raw });
      pushMsg({ kind: "agent", text: out.question });
    } else if (out.draft) {
      setDraft(out.draft);
    }
  };

  const handleReceiptUpload = async (file: File) => {
    if (showClaimLine) return showWho(WHO_MESSAGE);
    setBusyLabel("reading receipt…");
    try {
      const base64 = await readFileAsBase64(file);
      const upload = await invokeAction("asset.upload", { bytes: base64, encoding: "base64", filename: file.name });
      if (upload.status !== "succeeded") {
        setBusyLabel(null);
        pushMsg({ kind: "agent", text: `Upload failed: ${upload.message}` });
        return;
      }
      const uploaded = upload.output as { readonly path: string };
      pushMsg({ kind: "tool", text: `${file.name} → ${uploaded.path}` });
      const draftRes = await invokeAction("ext.kitty.draft", { groupId: group.id, receiptAsset: uploaded.path, via: "scan" });
      setBusyLabel(null);
      if (draftRes.status !== "succeeded") return pushMsg({ kind: "agent", text: draftRes.message });
      const out = draftRes.output as DraftOut;
      if (out.kind === "who") return showWho(out.message);
      draftText.current = "";
      if (out.draft) {
        setDraft(out.draft);
        pushMsg({
          kind: "agent",
          text: `Read receipt (${out.draft.items.length} lines). Tap any chip to fix before adding.`,
        });
      } else if (out.question) {
        setPendingQuestion({
          question: out.question,
          partialDraft: out.partialDraft ?? null,
          originalText: "",
        });
        pushMsg({ kind: "agent", text: out.question });
      }
    } catch (err) {
      setBusyLabel(null);
      pushMsg({ kind: "agent", text: err instanceof Error ? err.message : "Could not read receipt" });
    }
  };

  const confirmDraft = async () => {
    if (draft === null || draft.shares.length === 0) return;
    setBusyLabel("saving…");
    const receipt = await invokeAction("ext.kitty.add", {
      groupId: draft.groupId,
      description: draft.description,
      date: draft.date,
      origAmount: draft.origAmount,
      origCurrency: draft.origCurrency,
      fxRate: draft.fxRate,
      fxDate: draft.fxDate,
      fxSource: draft.fxSource,
      amount: draft.amount,
      payerId: draft.payerId,
      category: draft.category,
      via: draft.via,
      kind: "expense",
      shares: draft.shares.map((s) => ({ memberId: s.memberId, weight: s.weight })),
      ...(draft.receiptAsset ? { receiptAsset: draft.receiptAsset } : {}),
      ...(draft.items.length > 0 ? { items: draft.items } : {}),
    });
    setBusyLabel(null);
    if (receipt.status !== "succeeded") {
      pushMsg({ kind: "agent", text: `Could not add expense: ${receipt.message}` });
      return;
    }
    const added = receipt.output as { readonly expenseId?: string };
    const addedDesc = draft.description;
    const addedAmt = formatMinor(draft.amount, draft.baseCurrency);
    const participants = draft.shares.map((s) => nameOf(s.memberId)).join(", ");
    setDraft(null);
    pushMsg({ kind: "note", text: `Added ${addedDesc} · ${addedAmt} · ${participants}` });
    onMutated();
    if (added.expenseId) {
      const expId = added.expenseId;
      onToast?.(`Added ${addedDesc} to the ledger.`, "Undo", () => {
        void invokeAction("ext.kitty.void", {
          expenseId: expId,
          via: "person",
          prompt: "Undid immediately after add",
        }).then(() => {
          pushMsg({ kind: "note", text: `Undid ${addedDesc} (voided).` });
          onMutated();
        });
      });
    }
  };

  const applyProposal = async () => {
    if (proposal === null) return;
    setBusyLabel("applying…");
    let receipt;
    if (proposal.patch.voided === true) {
      receipt = await invokeAction("ext.kitty.void", {
        expenseId: proposal.expenseId,
        via: "agent",
        prompt: proposal.prompt,
      });
    } else if (proposal.patch.voided === false) {
      receipt = await invokeAction("ext.kitty.restore", {
        expenseId: proposal.expenseId,
        via: "agent",
        prompt: proposal.prompt,
      });
    } else {
      const { voided: _v, ...restPatch } = proposal.patch;
      receipt = await invokeAction("ext.kitty.edit", {
        expenseId: proposal.expenseId,
        via: "agent",
        prompt: proposal.prompt,
        patch: restPatch,
      });
    }
    setBusyLabel(null);
    if (receipt.status !== "succeeded") {
      pushMsg({ kind: "agent", text: `Could not apply edit: ${receipt.message}` });
      return;
    }
    const out = receipt.output as { readonly editId?: string };
    const summary = proposal.summary;
    const expId = proposal.expenseId;
    const { voided } = proposal.patch;
    setProposal(null);
    pushMsg({ kind: "note", text: `Applied: ${summary}` });
    onMutated();
    if (out.editId) {
      const editId = out.editId;
      onToast?.(`Saved edit: ${summary}`, "Undo", () => {
        void undoLatest(expId, editId, voided).then((result) => {
          pushMsg({ kind: "note", text: result.status === "succeeded" ? `Undid: ${summary}` : result.message });
          onMutated();
        });
      });
    }
  };

  const setDraftFx = (nextRateStr: string, nextDateStr: string) => {
    setFxRateInput(nextRateStr);
    setFxDateInput(nextDateStr);
    const rate = Number.parseFloat(nextRateStr);
    if (!Number.isFinite(rate) || rate <= 0) return;
    updateDraft((cur) => {
      const nextAmt = convertMinorUnits(cur.origAmount, cur.origCurrency, cur.baseCurrency, rate);
      const nextShares = computeWeightedShares(
        nextAmt,
        cur.shares.map((s) => ({ memberId: s.memberId, weight: s.weight })),
        cur.payerId,
      );
      return {
        ...cur,
        fxRate: rate,
        fxDate: nextDateStr || cur.fxDate,
        fxSource: "manual",
        amount: nextAmt,
        shares: nextShares,
        doubtfulFields: cur.doubtfulFields.filter((f) => f !== "fxRate"),
      };
    });
  };

  const toggleDraftMember = (memberId: NodeId) => {
    updateDraft((cur) => {
      const has = cur.shares.some((s) => s.memberId === memberId);
      const nextWeights = has
        ? cur.shares.filter((s) => s.memberId !== memberId).map((s) => ({ memberId: s.memberId, weight: s.weight }))
        : [
            ...cur.shares.map((s) => ({ memberId: s.memberId, weight: s.weight })),
            { memberId, weight: 1 },
          ];
      if (nextWeights.length === 0) return cur;
      const ordered = members
        .map((m) => nextWeights.find((w) => w.memberId === m.id))
        .filter((w): w is { memberId: NodeId; weight: number } => w !== undefined);
      return {
        ...cur,
        shares: computeWeightedShares(cur.amount, ordered, cur.payerId),
        doubtfulFields: cur.doubtfulFields.filter((f) => f !== "shares"),
      };
    });
  };

  const setDraftWeight = (memberId: NodeId, weight: number) => {
    if (!Number.isFinite(weight) || weight <= 0) return;
    updateDraft((cur) => {
      const nextWeights = cur.shares.map((s) => ({
        memberId: s.memberId,
        weight: s.memberId === memberId ? weight : s.weight,
      }));
      return {
        ...cur,
        splitMode: "shares",
        shares: computeWeightedShares(cur.amount, nextWeights, cur.payerId),
      };
    });
  };

  const setDraftSplitMode = (mode: SplitMode) => {
    updateDraft((cur) => {
      const weights = cur.shares.map((s) => ({
        memberId: s.memberId,
        weight: mode === "equal" ? 1 : s.weight,
      }));
      return {
        ...cur,
        splitMode: mode,
        shares: computeWeightedShares(cur.amount, weights, cur.payerId),
      };
    });
  };

  const suggestions: readonly { readonly label: string; readonly prompt: string | null }[] = scopedExpense
    ? scopedExpense.voided
      ? [
          { label: "Restore it", prompt: "restore it" },
          { label: "What was my share?", prompt: "what was my share of this?" },
        ]
      : [
          { label: "Split 60/40", prompt: members.length >= 2 ? `make it 60/40 ${members[0]!.name}/${members[1]!.name}` : "split equally" },
          { label: "Change amount", prompt: "it was 50" },
          { label: "Void this", prompt: "void this" },
        ]
    : [
        { label: "Scan receipt", prompt: null },
        { label: "Who owes whom?", prompt: "Who owes whom?" },
        { label: "How much on food?", prompt: "How much on food?" },
        {
          label: members.length >= 2 ? `${members[1]!.name} paid 30 for dinner` : "30 for dinner",
          prompt: members.length >= 2 ? `${members[1]!.name} paid 30 for dinner` : "30 for dinner",
        },
      ];

  return (
    <div style={{ display: "flex", flexDirection: "column", height: "100%", minHeight: 0 }}>
      <div
        ref={feedRef}
        role="log"
        aria-live="polite"
        style={{
          flex: 1,
          minHeight: 0,
          overflowY: "auto",
          padding: phoneMode ? "12px 14px" : "12px",
          display: "flex",
          flexDirection: "column",
          gap: "10px",
        }}
      >
        {feed.map((msg) => {
          if (msg.kind === "user") {
            return (
              <div
                key={msg.id}
                style={{
                  alignSelf: "flex-end",
                  maxWidth: "85%",
                  display: "flex",
                  flexDirection: "column",
                  alignItems: "flex-end",
                  gap: "2px",
                }}
              >
                {msg.scope && (
                  <span style={{ fontSize: "var(--type-caption, 10px)", color: "var(--kitty-faint)" }}>
                    {msg.scope}
                  </span>
                )}
                <div
                  style={{
                    borderRadius: "var(--radius, 8px)",
                    background: "var(--kitty-chip-bg)",
                    padding: "6px 12px",
                    fontSize: "var(--type-ui, 13px)",
                  }}
                >
                  {msg.text}
                </div>
              </div>
            );
          }
          if (msg.kind === "note") {
            return (
              <div
                key={msg.id}
                style={{
                  display: "flex",
                  alignItems: "center",
                  gap: "6px",
                  fontSize: "var(--type-label, 11px)",
                  color: "var(--kitty-faint)",
                }}
              >
                <CheckIcon size={12} color="var(--success, #68b457)" />
                <span>{msg.text}</span>
              </div>
            );
          }
          if (msg.kind === "tool") {
            return (
              <div
                key={msg.id}
                style={{
                  borderRadius: "calc(var(--radius, 8px) - 2px)",
                  border: "1px solid var(--kitty-border)",
                  background: "var(--kitty-hover)",
                  padding: "6px 10px",
                  display: "flex",
                  alignItems: "center",
                  gap: "8px",
                  fontSize: "var(--type-meta, 12px)",
                }}
              >
                <CheckIcon size={13} color="var(--success, #68b457)" />
                <span style={{ fontWeight: 500 }}>Uploaded receipt</span>
                <code style={{ fontSize: "10px", color: "var(--kitty-faint)", overflow: "hidden", textOverflow: "ellipsis" }}>
                  {msg.text}
                </code>
              </div>
            );
          }
          return (
            <div key={msg.id}>
              <p
                style={{
                  margin: 0,
                  fontSize: "var(--type-ui, 13px)",
                  lineHeight: 1.55,
                  fontWeight: 400,
                  color: msg.id === "welcome" ? "var(--kitty-muted)" : "var(--foreground)",
                }}
              >
                {phoneMode && (
                  <span style={{ fontWeight: 700, marginRight: "6px", fontSize: "12px" }}>
                    <span className="kitty-hl">Kitty</span>
                  </span>
                )}
                {msg.text}
              </p>
              {msg.who && showClaimLine && onClaim && (
                <ClaimLine members={members} claiming={claiming} onClaim={onClaim} variant="chat" />
              )}
            </div>
          );
        })}

        {busyLabel && (
          <div
            role="status"
            style={{
              display: "inline-flex",
              alignItems: "center",
              gap: "6px",
              fontSize: "var(--type-meta, 12px)",
              color: "var(--kitty-muted)",
            }}
          >
            <SparkIcon size={13} />
            <span>{busyLabel}</span>
          </div>
        )}

        {draft !== null && (
          <div role="group" aria-label="Draft expense" className="kitty-proposal">
            <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: "8px" }}>
              <span style={{ fontSize: "var(--type-meta, 12px)", fontWeight: 600 }}>
                Add to {group.name}?
              </span>
              <span style={{ fontSize: "var(--type-caption, 10px)", color: "var(--kitty-faint)" }}>
                {draft.sourceLabel} · {draft.fxDate}
              </span>
            </div>

            <div style={{ display: "flex", alignItems: "baseline", justifyContent: "space-between", gap: "8px" }}>
              <input
                aria-label="Draft description"
                value={draft.description}
                onChange={(ev) => updateDraft((c) => ({ ...c, description: ev.target.value }))}
                className={draft.doubtfulFields.includes("description") ? "kitty-doubtful" : undefined}
                style={{
                  flex: 1,
                  minWidth: 0,
                  border: "1px solid transparent",
                  borderBottomColor: "var(--kitty-border)",
                  background: "transparent",
                  fontSize: "var(--type-note, 14px)",
                  fontWeight: 600,
                  padding: "2px 0",
                }}
              />
              {editingAmt ? (
                <input
                  aria-label="Draft amount"
                  inputMode="decimal"
                  value={amtInput}
                  autoFocus
                  onChange={(ev) => setAmtInput(ev.target.value)}
                  onBlur={() => {
                    const v = Number.parseFloat(amtInput.replace(",", "."));
                    if (Number.isFinite(v) && v > 0) {
                      updateDraft((cur) => {
                        const nextOrig = toMinorUnits(v, cur.origCurrency);
                        const nextBase = convertMinorUnits(nextOrig, cur.origCurrency, cur.baseCurrency, cur.fxRate);
                        return {
                          ...cur,
                          origAmount: nextOrig,
                          amount: nextBase,
                          shares: computeWeightedShares(
                            nextBase,
                            cur.shares.map((s) => ({ memberId: s.memberId, weight: s.weight })),
                            cur.payerId,
                          ),
                        };
                      });
                    }
                    setEditingAmt(false);
                  }}
                  onKeyDown={(ev) => {
                    if (ev.key === "Enter") (ev.target as HTMLInputElement).blur();
                    if (ev.key === "Escape") setEditingAmt(false);
                  }}
                  style={{
                    width: "84px",
                    textAlign: "right",
                    fontSize: "var(--type-lead, 16px)",
                    fontWeight: 600,
                    border: "1px solid var(--kitty-primary)",
                    borderRadius: "4px",
                    padding: "2px 6px",
                    background: "var(--background)",
                  }}
                />
              ) : (
                <button
                  type="button"
                  title="Edit amount"
                  onClick={() => {
                    setAmtInput(fromMinorUnits(draft.origAmount, draft.origCurrency).toFixed(2));
                    setEditingAmt(true);
                  }}
                  className={`kitty-num kitty-phone-mono ${draft.doubtfulFields.includes("amount") ? "kitty-doubtful" : ""}`}
                  style={{
                    border: 0,
                    background: "transparent",
                    padding: "2px 4px",
                    fontSize: phoneMode ? "22px" : "var(--type-lead, 16px)",
                    fontWeight: 600,
                  }}
                >
                  <span className={phoneMode ? "kitty-hl" : undefined}>
                    {formatMinor(draft.amount, draft.baseCurrency)}
                  </span>
                </button>
              )}
            </div>

            {draft.origCurrency !== draft.baseCurrency && (
              <div
                className={draft.doubtfulFields.includes("fxRate") ? "kitty-doubtful" : undefined}
                style={{
                  display: "flex",
                  flexDirection: "column",
                  gap: "6px",
                  fontSize: "var(--type-label, 11px)",
                  color: "var(--kitty-muted)",
                  padding: "7px 8px",
                  borderRadius: "calc(var(--radius, 8px) - 2px)",
                  border: "1px solid var(--kitty-hairline)",
                  background: "var(--background)",
                }}
              >
                <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: "8px" }}>
                  <span className="kitty-num" style={{ fontWeight: 600, color: "var(--foreground)" }}>
                    {formatMinor(draft.origAmount, draft.origCurrency)} {draft.origCurrency}
                  </span>
                  <span style={{ color: "var(--kitty-faint)" }}>
                    {draft.fxSource === "frankfurter"
                      ? "ECB / Frankfurter"
                      : draft.fxSource === "group-last"
                        ? "last group rate"
                        : "manual rate"}
                  </span>
                </div>
                <div style={{ display: "flex", flexWrap: "wrap", alignItems: "center", gap: "10px" }}>
                  <label style={{ display: "inline-flex", alignItems: "center", gap: "5px" }}>
                    <span style={{ color: "var(--kitty-faint)" }}>Rate</span>
                    <input
                      aria-label="FX rate"
                      inputMode="decimal"
                      className="kitty-num"
                      value={fxRateInput}
                      onChange={(ev) => setDraftFx(ev.target.value, fxDateInput)}
                      style={{
                        width: "70px",
                        border: "1px solid var(--kitty-border)",
                        borderRadius: "4px",
                        padding: "2px 6px",
                        background: "var(--background)",
                        fontSize: "var(--type-label, 11px)",
                      }}
                    />
                  </label>
                  <label style={{ display: "inline-flex", alignItems: "center", gap: "5px" }}>
                    <span style={{ color: "var(--kitty-faint)" }}>Date</span>
                    <input
                      aria-label="FX rate date"
                      className="kitty-num"
                      value={fxDateInput}
                      onChange={(ev) => setDraftFx(fxRateInput, ev.target.value)}
                      style={{
                        width: "90px",
                        border: "1px solid var(--kitty-border)",
                        borderRadius: "4px",
                        padding: "2px 6px",
                        background: "var(--background)",
                        fontSize: "var(--type-label, 11px)",
                      }}
                    />
                  </label>
                </div>
              </div>
            )}

            <div style={{ display: "flex", alignItems: "center", gap: "5px", flexWrap: "wrap" }}>
              <span style={{ width: "52px", fontSize: "var(--type-label, 11px)", color: "var(--kitty-muted)" }}>
                Paid by
              </span>
              {members.map((m) => {
                const on = draft.payerId === m.id;
                return (
                  <button
                    key={m.id}
                    type="button"
                    aria-pressed={on}
                    onClick={() =>
                      updateDraft((c) => ({
                        ...c,
                        payerId: m.id,
                        shares: computeWeightedShares(
                          c.amount,
                          c.shares.map((s) => ({ memberId: s.memberId, weight: s.weight })),
                          m.id,
                        ),
                      }))
                    }
                    className="kitty-pill"
                  >
                    {m.name}
                  </button>
                );
              })}
            </div>

            <div style={{ display: "flex", alignItems: "center", gap: "5px", flexWrap: "wrap" }}>
              <span style={{ width: "52px", fontSize: "var(--type-label, 11px)", color: "var(--kitty-muted)" }}>
                Split
              </span>
              <button
                type="button"
                aria-pressed={draft.splitMode === "equal"}
                onClick={() => setDraftSplitMode("equal")}
                className="kitty-pill"
              >
                Equal
              </button>
              <button
                type="button"
                aria-pressed={draft.splitMode === "shares"}
                onClick={() => setDraftSplitMode("shares")}
                className="kitty-pill"
              >
                Shares (2:1)
              </button>
            </div>

            <div
              className={draft.doubtfulFields.includes("shares") ? "kitty-doubtful" : undefined}
              style={{ display: "flex", alignItems: "center", gap: "5px", flexWrap: "wrap", paddingLeft: "57px" }}
            >
              {members.map((m) => {
                const share = draft.shares.find((s) => s.memberId === m.id);
                const on = share !== undefined;
                return (
                  <span key={m.id} style={{ display: "inline-flex", alignItems: "center", gap: "4px" }}>
                    <button
                      type="button"
                      aria-pressed={on}
                      onClick={() => toggleDraftMember(m.id)}
                      className="kitty-pill"
                      style={{ textDecoration: on ? "none" : "line-through", opacity: on ? 1 : 0.55 }}
                    >
                      {on ? "✓ " : ""}
                      {m.name}
                    </button>
                    {on && draft.splitMode === "shares" && (
                      <input
                        aria-label={`${m.name} share weight`}
                        type="number"
                        min={1}
                        step={1}
                        value={share.weight}
                        onChange={(ev) => setDraftWeight(m.id, Number.parseFloat(ev.target.value))}
                        style={{
                          width: "46px",
                          border: "1px solid var(--kitty-border)",
                          borderRadius: "4px",
                          padding: "3px 4px",
                          fontSize: "var(--type-meta, 12px)",
                          background: "var(--background)",
                        }}
                      />
                    )}
                  </span>
                );
              })}
            </div>

            <div style={{ display: "flex", alignItems: "center", gap: "5px", flexWrap: "wrap" }}>
              <span style={{ width: "52px", fontSize: "var(--type-label, 11px)", color: "var(--kitty-muted)" }}>
                Category
              </span>
              <button
                type="button"
                title="Cycle category"
                onClick={() =>
                  updateDraft((c) => {
                    const idx = KITTY_CATEGORIES.indexOf(
                      c.category as (typeof KITTY_CATEGORIES)[number],
                    );
                    const nextCat: ExpenseCategory =
                      KITTY_CATEGORIES[(idx + 1) % KITTY_CATEGORIES.length] ?? "Other";
                    return { ...c, category: nextCat };
                  })
                }
                style={tagChipStyle(CATEGORY_COLORS[draft.category] ?? CATEGORY_COLORS.Other)}
              >
                <span style={{ opacity: 0.6 }}>#</span>
                {draft.category.toLowerCase()}
              </button>
            </div>

            <div
              className="kitty-num kitty-phone-mono"
              style={{ fontSize: "var(--type-label, 11px)", color: "var(--kitty-muted)" }}
            >
              {draft.shares
                .map((s) => `${nameOf(s.memberId)} ${formatMinor(s.amount, draft.baseCurrency)}`)
                .join(" · ")}
            </div>

            <div style={{ display: "flex", gap: "8px", marginTop: "2px" }}>
              <button
                type="button"
                className="kitty-btn-primary"
                style={{ flex: phoneMode ? 1 : undefined }}
                disabled={busyLabel !== null || draft.shares.length === 0}
                onClick={() => void confirmDraft()}
              >
                Add expense
              </button>
              <button
                type="button"
                className="kitty-btn"
                onClick={() => {
                  setDraft(null);
                  pushMsg({ kind: "note", text: "Discarded draft. Nothing saved." });
                }}
              >
                Discard
              </button>
            </div>
          </div>
        )}

        {proposal !== null && (
          <div role="group" aria-label="Proposed change" className="kitty-proposal">
            <span style={{ fontSize: "var(--type-meta, 12px)", fontWeight: 600 }}>
              Proposed change
            </span>
            <div style={{ display: "flex", flexDirection: "column", gap: "4px" }}>
              {proposal.changes
                .filter(
                  (c) =>
                    !(
                      c.field === "origAmount" &&
                      proposal.changes.some((other) => other.field === "amount")
                    ),
                )
                .map((c, idx) => (
                  <div
                    key={idx}
                    className="kitty-num"
                    style={{
                      display: "grid",
                      gridTemplateColumns: "70px minmax(0, 1fr)",
                      gap: "6px",
                      fontSize: "var(--type-meta, 12px)",
                    }}
                  >
                    <span style={{ color: "var(--kitty-muted)" }}>
                      {c.field === "payerId"
                        ? "Paid by"
                        : c.field === "description"
                          ? "Name"
                          : c.field.charAt(0).toUpperCase() + c.field.slice(1)}
                    </span>
                    <span>
                      <span style={{ textDecoration: "line-through", color: "var(--kitty-faint)" }}>
                        {c.field === "amount"
                          ? formatMinor(Number(c.old), group.currency)
                          : c.field === "payerId"
                            ? nameOf(String(c.old))
                            : typeof c.old === "string"
                              ? c.old
                              : JSON.stringify(c.old)}
                      </span>
                      <span style={{ margin: "0 6px", color: "var(--kitty-faint)" }}>→</span>
                      <span style={{ fontWeight: 600 }}>
                        {c.field === "amount"
                          ? formatMinor(Number(c.new), group.currency)
                          : c.field === "payerId"
                            ? nameOf(String(c.new))
                            : typeof c.new === "string"
                              ? c.new
                              : JSON.stringify(c.new)}
                      </span>
                    </span>
                  </div>
                ))}
            </div>
            <span style={{ fontSize: "var(--type-label, 11px)", color: "var(--kitty-faint)" }}>
              From “{proposal.prompt}”. You can undo this in Edits.
            </span>
            <div style={{ display: "flex", gap: "8px" }}>
              <button
                type="button"
                className="kitty-btn-primary"
                disabled={busyLabel !== null}
                onClick={() => void applyProposal()}
              >
                Apply
              </button>
              <button
                type="button"
                className="kitty-btn"
                onClick={() => {
                  setProposal(null);
                  pushMsg({ kind: "note", text: "Cancelled. Nothing changed." });
                }}
              >
                Cancel
              </button>
            </div>
          </div>
        )}
      </div>

      <div
        style={{
          flex: "none",
          borderTop: "1px solid var(--kitty-hairline)",
          padding: "10px 12px 12px",
          display: "flex",
          flexDirection: "column",
          gap: "8px",
        }}
      >
        <div className="kitty-chip-row">
          {suggestions.map((s) => (
            <button
              key={s.label}
              type="button"
              className="kitty-pill"
              style={{ fontSize: "var(--type-label, 11px)", padding: "3px 9px" }}
              onClick={() => {
                if (s.prompt === null) {
                  fileRef.current?.click();
                } else {
                  void handleSubmit(s.prompt);
                }
              }}
            >
              {s.label}
            </button>
          ))}
        </div>

        <input
          ref={fileRef}
          type="file"
          accept="image/png,image/jpeg,image/webp,image/gif"
          style={{ display: "none" }}
          onChange={(ev) => {
            const file = ev.target.files?.[0];
            ev.target.value = "";
            if (file) void handleReceiptUpload(file);
          }}
        />

        <div
          style={{
            display: "flex",
            alignItems: "center",
            gap: "6px",
            borderRadius: "var(--radius, 8px)",
            border: "1px solid var(--kitty-border)",
            background: "var(--background)",
            padding: "4px 6px 4px 10px",
          }}
        >
          <input
            aria-label={scopedExpense ? "Ask Kitty to change this expense" : "Message Kitty"}
            value={input}
            onChange={(ev) => setInput(ev.target.value)}
            onKeyDown={(ev) => {
              if (ev.key === "Enter") {
                ev.preventDefault();
                void handleSubmit();
              }
            }}
            placeholder={
              pendingQuestion
                ? "Answer Kitty’s question…"
                : scopedExpense
                  ? "Ask Kitty to change this expense…"
                  : "Tell Kitty what happened…"
            }
            style={{
              flex: 1,
              minWidth: 0,
              height: phoneMode ? "40px" : "28px",
              border: 0,
              outline: "none",
              background: "transparent",
              fontSize: "var(--type-ui, 13px)",
            }}
          />
          <button
            type="button"
            className="kitty-icon-btn"
            aria-label="Scan a receipt"
            title="Scan a receipt"
            onClick={() => fileRef.current?.click()}
          >
            <CameraIcon size={16} />
          </button>
          <button
            type="button"
            className="kitty-btn-primary"
            aria-label="Send"
            title="Send"
            disabled={!input.trim() || busyLabel !== null}
            style={{ padding: "5px 8px" }}
            onClick={() => void handleSubmit()}
          >
            <SendIcon size={14} />
          </button>
        </div>

        <div
          style={{
            display: "flex",
            justifyContent: "space-between",
            fontSize: "var(--type-caption, 10px)",
            color: "var(--kitty-faint)",
          }}
        >
          <span>Rules parse locally; Kitty never writes without your confirm.</span>
          <span>
            {aiAvailable === null ? "AI…" : aiAvailable ? "AI on" : "AI off"}
          </span>
        </div>
      </div>
    </div>
  );
}
