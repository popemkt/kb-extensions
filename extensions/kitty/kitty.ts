/**
 * Kitty: shared group expenses as plain kb nodes, settled in the fewest transfers.
 * Server half: seeds the six Kitty tags, fields, settings, and views; checks ledger
 * writes and registers draft, add, edit, revert, void,
 * restore, settle, ask, and whoami actions.
 */
import * as sdk from "kb-ext-sdk";
import {
  ActionPoint,
  Effect,
  Schema,
  actionAvailable,
  currentPerson,
  declarationPlugin,
  definePlugin,
  extensionNamespace,
  invokeAction,
  provideAction,
  type ActionSchema,
  type CodedError,
  type FailureCode,
  type NodeId,
  type PropValue,
} from "kb-ext-sdk";
import {
  buildAskQueryPickerPrompt,
  buildDraftPrompt,
  parseAiDraftReply,
  parseAskQueryReply,
  pickAskQueryByRules,
} from "./kitty/ai.ts";
import { resolveFxRate } from "./kitty/fx.ts";
import {
  CLAIM_CALLERS,
  NO_IDENTITY_MESSAGE,
  WHO_MESSAGE,
  callerMemberIdFor,
  displayPersonId,
  isKnownPerson,
  matchMemberForPerson,
} from "./kitty/identity.ts";
import {
  boolPropOf,
  buildAddExpenseBatch,
  buildEditExpenseBatch,
  decodeExpense,
  decodeGroup,
  decodeMember,
  makeKittyNodeId,
  nodeHasTag,
  normalizeEditPatch,
  rememberedFxRates,
  sharesWithNotes,
  strPropOf,
  type ExpensePatch,
  type RawNodeLike,
} from "./kitty/ledger.ts";
import {
  computeBalances,
  computeSettleUpPlan,
  computeWeightedShares,
  convertMinorUnits,
  formatMinor,
} from "./kitty/money.ts";
import {
  applyClarificationToDraft,
  matchExplicitPayer,
  mentionsSelf,
  parseEditProposalRules,
  parseExpenseRules,
} from "./kitty/parser.ts";
import {
  KITTY_EXTENSION_NODE,
  KITTY_FIELDS,
  KITTY_SETTINGS,
  KITTY_TAGS,
  declaration,
  type EditVia,
  type ExpenseCategory,
  type ExpenseDraft,
  type ExpenseKind,
  type ExpenseVia,
  type FxRateSource,
  type KittyExpense,
  type KittyGroup,
  type KittyMember,
} from "./kitty/schema.ts";

if (sdk.validationChecks !== true) throw new Error("Kitty needs a newer kb: update kb first");

export { declaration };

function coded(code: FailureCode, message: string, details?: unknown): CodedError {
  const err = new Error(message) as CodedError & { code: FailureCode; details?: unknown };
  err.code = code;
  if (details !== undefined) err.details = details;
  return err;
}

/** Combine Effect 4 StandardSchemaV1 + StandardJSONSchemaV1 with zero extra dependencies. */
function makeActionSchema(schema: Parameters<typeof Schema.toStandardSchemaV1>[0]): ActionSchema {
  const standard = Schema.toStandardSchemaV1(schema);
  const json = Schema.toStandardJSONSchemaV1(schema as Parameters<typeof Schema.toStandardJSONSchemaV1>[0]);
  return {
    "~standard": {
      ...standard["~standard"],
      jsonSchema: json["~standard"].jsonSchema,
    },
  } as ActionSchema;
}

const AnyOutputSchema: ActionSchema = { parse: (v: unknown) => v };

function todayIso(): string {
  return new Date().toISOString().slice(0, 10);
}

function nowIso(): string {
  return new Date().toISOString();
}

/** Flatten a `node.get` pullSubtree result into a map of RawNodeLike entries. */
function flattenSubtree(raw: unknown, out: Map<NodeId, RawNodeLike> = new Map()): RawNodeLike | null {
  if (typeof raw !== "object" || raw === null) return null;
  const rec = raw as Record<string, unknown>;
  if (typeof rec["id"] !== "string" || rec["missing"] === true) return null;
  const id = rec["id"];
  const text = typeof rec["text"] === "string" ? rec["text"] : "";
  const props =
    typeof rec["props"] === "object" && rec["props"] !== null
      ? (rec["props"] as Record<NodeId, PropValue[]>)
      : {};
  const rawChildren = Array.isArray(rec["children"]) ? rec["children"] : [];
  const childIds: NodeId[] = [];
  for (const child of rawChildren) {
    if (typeof child === "string") {
      childIds.push(child);
    } else if (typeof child === "object" && child !== null) {
      const cRec = child as Record<string, unknown>;
      if (typeof cRec["id"] === "string") {
        childIds.push(cRec["id"]);
        flattenSubtree(child, out);
      }
    }
  }
  const node: RawNodeLike = { id, text, props, children: childIds };
  out.set(id, node);
  return node;
}

const getSubtree = Effect.fn("kitty.getSubtree")(function* (id: NodeId, depth: number) {
  const receipt = yield* invokeAction("node.get", { id, depth });
  if (receipt.status === "failed") {
    return yield* Effect.fail(coded(receipt.code, receipt.message, receipt.details));
  }
  const output = receipt.output as { readonly node?: unknown } | null;
  const map = new Map<NodeId, RawNodeLike>();
  const root = flattenSubtree(output?.node, map);
  if (root === null) {
    return yield* Effect.fail(coded("not_found", `Node not found: ${id}`));
  }
  return { root, map };
});

const readAiSetting = Effect.fn("kitty.readAiSetting")(function* () {
  const receipt = yield* invokeAction("node.get", { id: KITTY_EXTENSION_NODE, depth: 0 });
  if (receipt.status === "failed") return true;
  const output = receipt.output as { readonly node?: unknown } | null;
  const node = flattenSubtree(output?.node);
  if (node === null) return true;
  const explicit = boolPropOf(node, KITTY_SETTINGS.aiEnabled);
  return explicit ?? true;
});

const readFxFetchSetting = Effect.fn("kitty.readFxFetchSetting")(function* () {
  const receipt = yield* invokeAction("node.get", { id: KITTY_EXTENSION_NODE, depth: 0 });
  if (receipt.status === "failed") return true;
  const output = receipt.output as { readonly node?: unknown } | null;
  const node = flattenSubtree(output?.node);
  if (node === null) return true;
  const explicit = boolPropOf(node, KITTY_SETTINGS.fxFetchEnabled);
  return explicit ?? true;
});

const enrichDraftFx = Effect.fn("kitty.enrichDraftFx")(function* (
  draft: ExpenseDraft,
  rememberedRates: Readonly<Record<string, { readonly rate: number; readonly date: string }>>,
  fetchEnabled: boolean,
) {
  if (draft.origCurrency.toUpperCase() === draft.baseCurrency.toUpperCase()) {
    return draft;
  }
  const resolved = yield* Effect.promise(() =>
    resolveFxRate({
      fromCurrency: draft.origCurrency,
      toCurrency: draft.baseCurrency,
      date: draft.date,
      rememberedRates,
      fetchEnabled,
    }),
  );
  const nextAmount = convertMinorUnits(
    draft.origAmount,
    draft.origCurrency,
    draft.baseCurrency,
    resolved.rate,
  );
  const nextShares = computeWeightedShares(
    nextAmount,
    draft.shares.map((s) => ({ memberId: s.memberId, weight: s.weight })),
    draft.payerId,
  );
  const nextDoubt = resolved.doubtful
    ? draft.doubtfulFields.includes("fxRate")
      ? draft.doubtfulFields
      : [...draft.doubtfulFields, "fxRate"]
    : draft.doubtfulFields.filter((f) => f !== "fxRate");
  return {
    ...draft,
    fxRate: resolved.rate,
    fxDate: resolved.date,
    fxSource: resolved.source,
    amount: nextAmount,
    shares: nextShares,
    doubtfulFields: nextDoubt,
  };
});

const readDefaultCurrency = Effect.fn("kitty.readDefaultCurrency")(function* () {
  const receipt = yield* invokeAction("node.get", { id: KITTY_EXTENSION_NODE, depth: 0 });
  if (receipt.status === "failed") return "EUR";
  const output = receipt.output as { readonly node?: unknown } | null;
  const node = flattenSubtree(output?.node);
  return (strPropOf(node ?? undefined, KITTY_SETTINGS.defaultCurrency) ?? "EUR").toUpperCase();
});

const loadGroupMembers = Effect.fn("kitty.loadGroupMembers")(function* (groupId: NodeId, depth = 0) {
  const { root, map } = yield* getSubtree(groupId, depth);
  if (!nodeHasTag(root, KITTY_TAGS.group)) {
    return yield* Effect.fail(coded("invalid_input", `Node ${groupId} is not tagged #kitty-group`));
  }
  const group: KittyGroup = decodeGroup(root);
  const members: KittyMember[] = [];
  for (const memberId of group.memberIds) {
    const receipt = yield* invokeAction("node.get", { id: memberId, depth: 0 });
    if (receipt.status === "succeeded") {
      const mNode = flattenSubtree((receipt.output as { readonly node?: unknown } | null)?.node);
      if (mNode !== null) members.push(decodeMember(mNode));
    }
  }
  return { root, map, group, members };
});

const loadGroupContext = Effect.fn("kitty.loadGroupContext")(function* (groupId: NodeId) {
  const { root, map, group, members } = yield* loadGroupMembers(groupId, 2);
  const memberNames = new Map(members.map((m) => [m.id, m.name]));
  const expenses: KittyExpense[] = [];
  for (const childId of root.children) {
    const child = map.get(childId);
    if (child !== undefined && nodeHasTag(child, KITTY_TAGS.expense)) {
      const exp = decodeExpense(
        child,
        group.id,
        (id) => map.get(id),
        (id) => memberNames.get(id),
      );
      if (exp !== null) expenses.push(exp);
    }
  }
  return { group, members, expenses };
});

const loadExpenseWithParentGroup = Effect.fn("kitty.loadExpense")(function* (expenseId: NodeId) {
  // Include the share rows' own children before deciding whether a row can go.
  const { root, map } = yield* getSubtree(expenseId, 2);
  if (!nodeHasTag(root, KITTY_TAGS.expense)) {
    return yield* Effect.fail(coded("invalid_input", `Node ${expenseId} is not tagged #kitty-expense`));
  }

  // Find parent #kitty-group via datalog if possible
  const queryReceipt = yield* invokeAction("graph.query", {
    query: `[:find ?gid :where [?t :node/id ${JSON.stringify(KITTY_TAGS.group)}] [?g :f/sys.f.type ?t] [?e :node/id ${JSON.stringify(expenseId)}] [?g :node/child ?e] [?g :node/id ?gid]]`,
  });
  let groupId: NodeId | null = null;
  let members: KittyMember[] = [];
  let baseCurrency = yield* readDefaultCurrency();

  if (queryReceipt.status === "succeeded") {
    const rows = (queryReceipt.output as { readonly rows?: unknown[][] } | null)?.rows;
    const firstId = rows?.[0]?.[0];
    if (typeof firstId === "string") {
      groupId = firstId;
      const gCtx = yield* loadGroupContext(firstId);
      members = gCtx.members;
      baseCurrency = gCtx.group.currency;
    }
  }

  const memberNames = new Map(members.map((m) => [m.id, m.name]));
  const expense = decodeExpense(
    root,
    groupId,
    (id) => map.get(id),
    (id) => memberNames.get(id),
  );
  if (expense === null) {
    return yield* Effect.fail(coded("internal", `Could not decode expense ${expenseId}`));
  }
  const keepAsNotes = sharesWithNotes(expense, map, memberNames, baseCurrency);
  if (keepAsNotes.size > 0) {
    const trash = yield* invokeAction("trash.list", {});
    if (trash.status === "failed") return yield* Effect.fail(coded(trash.code, trash.message, trash.details));
    if ((trash.output as { on: boolean }).on) keepAsNotes.clear();
  }
  return { expense, groupId, members, baseCurrency, keepAsNotes };
});

// ---- Action input schemas ----

const ShareInputSchema = Schema.Struct({
  memberId: Schema.String,
  weight: Schema.optional(Schema.Finite),
  exactAmount: Schema.optional(Schema.Finite),
});

const ReceiptItemInputSchema = Schema.Struct({
  text: Schema.String,
  amount: Schema.Finite,
  memberIds: Schema.optional(Schema.Array(Schema.String)),
});

const DraftInputSchema = makeActionSchema(
  Schema.Struct({
    groupId: Schema.String,
    text: Schema.optional(Schema.String),
    receiptAsset: Schema.optional(Schema.String),
    receiptText: Schema.optional(Schema.String),
    clarification: Schema.optional(Schema.String),
    previousDraft: Schema.optional(Schema.Unknown),
    expenseId: Schema.optional(Schema.String),
    via: Schema.optional(Schema.Literals(["chat", "scan", "voice", "settle-up"])),
    structured: Schema.optional(
      Schema.Struct({
        description: Schema.String,
        date: Schema.optional(Schema.String),
        origAmount: Schema.Finite,
        origCurrency: Schema.optional(Schema.String),
        fxRate: Schema.optional(Schema.Finite),
        fxDate: Schema.optional(Schema.String),
        fxSource: Schema.optional(Schema.Literals(["frankfurter", "group-last", "manual", "same-currency"])),
        payerId: Schema.String,
        category: Schema.optional(Schema.String),
        via: Schema.optional(Schema.Literals(["chat", "scan", "voice", "settle-up"])),
        shares: Schema.Array(ShareInputSchema),
        receiptAsset: Schema.optional(Schema.String),
        items: Schema.optional(Schema.Array(ReceiptItemInputSchema)),
      }),
    ),
  }),
);

const AddInputSchema = makeActionSchema(
  Schema.Struct({
    groupId: Schema.String,
    description: Schema.String,
    date: Schema.optional(Schema.String),
    origAmount: Schema.Finite,
    origCurrency: Schema.optional(Schema.String),
    fxRate: Schema.optional(Schema.Finite),
    fxDate: Schema.optional(Schema.String),
    fxSource: Schema.optional(Schema.Literals(["frankfurter", "group-last", "manual", "same-currency"])),
    amount: Schema.optional(Schema.Finite),
    payerId: Schema.String,
    category: Schema.optional(Schema.String),
    via: Schema.optional(Schema.Literals(["chat", "scan", "voice", "settle-up"])),
    kind: Schema.optional(Schema.Literals(["expense", "transfer"])),
    shares: Schema.Array(ShareInputSchema),
    receiptAsset: Schema.optional(Schema.String),
    items: Schema.optional(Schema.Array(ReceiptItemInputSchema)),
  }),
);

const EditInputSchema = makeActionSchema(
  Schema.Struct({
    expenseId: Schema.String,
    via: Schema.optional(Schema.Literals(["person", "agent", "settle-up"])),
    prompt: Schema.optional(Schema.String),
    patch: Schema.Struct({
      description: Schema.optional(Schema.String),
      date: Schema.optional(Schema.String),
      amount: Schema.optional(Schema.Finite),
      origAmount: Schema.optional(Schema.Finite),
      origCurrency: Schema.optional(Schema.String),
      fxRate: Schema.optional(Schema.Finite),
      fxDate: Schema.optional(Schema.String),
      fxSource: Schema.optional(Schema.Literals(["frankfurter", "group-last", "manual", "same-currency"])),
      payerId: Schema.optional(Schema.String),
      category: Schema.optional(Schema.String),
      shares: Schema.optional(Schema.Array(ShareInputSchema)),
    }),
  }),
);

const RevertInputSchema = makeActionSchema(
  Schema.Struct({
    expenseId: Schema.String,
    editId: Schema.String,
  }),
);

const VoidRestoreInputSchema = makeActionSchema(
  Schema.Struct({
    expenseId: Schema.String,
    via: Schema.optional(Schema.Literals(["person", "agent", "settle-up"])),
    prompt: Schema.optional(Schema.String),
  }),
);

const SettleInputSchema = makeActionSchema(
  Schema.Struct({
    groupId: Schema.String,
    fromMemberId: Schema.String,
    toMemberId: Schema.String,
    amount: Schema.Finite,
    date: Schema.optional(Schema.String),
  }),
);

const AskInputSchema = makeActionSchema(
  Schema.Struct({
    groupId: Schema.String,
    question: Schema.String,
    expenseId: Schema.optional(Schema.String),
  }),
);

const WhoamiInputSchema = makeActionSchema(
  Schema.Struct({
    groupId: Schema.optional(Schema.String),
  }),
);

const ClaimInputSchema = makeActionSchema(Schema.Struct({ groupId: Schema.String, memberId: Schema.optional(Schema.String) }));
const UnclaimInputSchema = makeActionSchema(Schema.Struct({ groupId: Schema.String }));

// ---- Action handlers ----

interface DraftInput {
  readonly groupId: string;
  readonly text?: string;
  readonly receiptAsset?: string;
  readonly receiptText?: string;
  readonly clarification?: string;
  readonly previousDraft?: unknown;
  readonly expenseId?: string;
  readonly via?: ExpenseVia;
  readonly structured?: {
    readonly description: string;
    readonly date?: string;
    readonly origAmount: number;
    readonly origCurrency?: string;
    readonly fxRate?: number;
    readonly fxDate?: string;
    readonly fxSource?: FxRateSource;
    readonly payerId: string;
    readonly category?: string;
    readonly via?: ExpenseVia;
    readonly shares: readonly { readonly memberId: string; readonly weight?: number }[];
    readonly receiptAsset?: string;
    readonly items?: readonly { readonly text: string; readonly amount: number }[];
  };
}

const draftEffect = Effect.fn("ext.kitty.draft")(function* (input: DraftInput) {
  const { group, members, expenses } = yield* loadGroupContext(input.groupId);
  const person = yield* currentPerson();
  const callerMember = matchMemberForPerson(person, members);
  const callerMemberId = callerMemberIdFor(person, callerMember, members);
  const rates = rememberedFxRates(expenses, group.currency);
  const today = todayIso();

  const agentOnHost = yield* actionAvailable("ext.agent.complete");
  const aiSetting = yield* readAiSetting();
  const aiAvailable = agentOnHost && aiSetting;
  const fxFetchEnabled = yield* readFxFetchSetting();
  const whoReply = (aiUsed = false) => ({ kind: "who" as const, message: WHO_MESSAGE, aiUsed, aiAvailable });

  // 1. Scoped edit proposal on an existing expense
  if (input.expenseId !== undefined) {
    const target = expenses.find((e) => e.id === input.expenseId);
    if (target === undefined) {
      return yield* Effect.fail(coded("not_found", `Expense ${input.expenseId} not found in group ${group.id}`));
    }
    const text = input.text?.trim() ?? "";
    if (!text) return yield* Effect.fail(coded("invalid_input", "Provide an edit instruction in text"));
    if (callerMemberId === null && mentionsSelf(text, false)) return whoReply();
    const proposal = parseEditProposalRules(text, target, members, group.currency, callerMemberId);
    if (proposal !== null) {
      return {
        kind: "edit-proposal" as const,
        proposal,
        aiUsed: false,
        aiAvailable,
      };
    }
    return {
      kind: "unparsed-edit" as const,
      expenseId: target.id,
      message: `Could not turn "${text}" into a change to ${target.description}. Try "make it 60/40 Ana/Bo", "Chi wasn't there", "it was 52", "Bo paid", "category fun", or "void this".`,
      aiUsed: false,
      aiAvailable,
    };
  }

  // 2. Pre-structured draft (e.g. from an MCP agent that drafted itself)
  if (input.structured !== undefined) {
    const s = input.structured;
    const origCurrency = (s.origCurrency ?? group.currency).toUpperCase();
    const isForeign = origCurrency !== group.currency.toUpperCase();
    const remembered = rates[`${origCurrency}->${group.currency.toUpperCase()}`];
    const resolvedFx =
      isForeign && s.fxRate === undefined
        ? yield* Effect.promise(() =>
            resolveFxRate({
              fromCurrency: origCurrency,
              toCurrency: group.currency,
              date: s.date ?? today,
              rememberedRates: rates,
              fetchEnabled: fxFetchEnabled,
            }),
          )
        : null;
    const fxRate = s.fxRate ?? resolvedFx?.rate ?? (isForeign ? (remembered?.rate ?? 1) : 1);
    const fxDate = s.fxDate ?? resolvedFx?.date ?? (isForeign ? (remembered?.date ?? today) : today);
    const fxSource: FxRateSource =
      s.fxSource ??
      (!isForeign ? "same-currency" : s.fxRate !== undefined ? "manual" : (resolvedFx?.source ?? "manual"));
    if (!Number.isInteger(s.origAmount) || s.origAmount <= 0) {
      return yield* Effect.fail(coded("invalid_input", "origAmount must be a positive integer in minor units"));
    }
    const origAmount = s.origAmount;
    const amount = isForeign ? convertMinorUnits(origAmount, origCurrency, group.currency, fxRate) : origAmount;
    const weights = s.shares.map((sh) => ({ memberId: sh.memberId, weight: sh.weight ?? 1 }));
    const computedShares = computeWeightedShares(amount, weights, s.payerId);
    const via: ExpenseVia = s.via ?? (s.receiptAsset ? "scan" : "chat");
    const cat = (
      ["Food", "Transport", "Stay", "Groceries", "Fun", "Other"].includes(s.category ?? "")
        ? s.category
        : "Other"
    ) as ExpenseCategory;
    const draft: ExpenseDraft = {
      groupId: group.id,
      description: s.description.trim() || "Expense",
      date: s.date ?? today,
      origAmount,
      origCurrency,
      fxRate,
      fxDate,
      fxSource,
      amount,
      baseCurrency: group.currency,
      payerId: s.payerId,
      category: cat,
      via,
      sourceLabel: via === "scan" ? "scanned" : via === "voice" ? "spoken" : "typed",
      splitMode: weights.every((w) => w.weight === weights[0]?.weight) ? "equal" : "shares",
      shares: computedShares,
      receiptAsset: s.receiptAsset ?? null,
      items: s.items ?? [],
      doubtfulFields: resolvedFx?.doubtful ? ["fxRate"] : [],
    };
    return { kind: "draft" as const, draft, aiUsed: false, aiAvailable };
  }

  // 3. Re-parsing with a single clarification answer (never asks a second question)
  if (callerMemberId === null && mentionsSelf(input.clarification ?? "", true)) return whoReply();
  if (input.clarification !== undefined && input.previousDraft !== undefined && typeof input.previousDraft === "object" && input.previousDraft !== null) {
    const prev = input.previousDraft as ExpenseDraft;
    const updated = applyClarificationToDraft(prev, input.clarification, {
      groupId: group.id,
      members,
      baseCurrency: group.currency,
      callerMemberId,
      today,
      rememberedRates: rates,
      via: prev.via,
      receiptAsset: prev.receiptAsset,
    });
    return { kind: "draft" as const, draft: updated, aiUsed: false, aiAvailable };
  }

  const via: ExpenseVia = input.via ?? (input.receiptAsset ? "scan" : "chat");
  const hasPhoto = typeof input.receiptAsset === "string" && input.receiptAsset.length > 0;
  const rawText = input.text?.trim() ?? "";
  const hasReceiptText = Boolean(input.receiptText?.trim());
  if (callerMemberId === null && (hasPhoto || hasReceiptText || rawText.length > 0)) {
    const namesPayer = matchExplicitPayer(rawText, members) !== null;
    if (!namesPayer || mentionsSelf(rawText, true)) return whoReply();
  }

  // 4. Rules first for typed text (when no receipt photo is attached)
  if (!hasPhoto && rawText.length > 0) {
    const ruled = parseExpenseRules(rawText, {
      groupId: group.id,
      members,
      baseCurrency: group.currency,
      callerMemberId,
      today,
      rememberedRates: rates,
      via,
      receiptAsset: null,
    });

    if (ruled.confident && ruled.draft !== null) {
      const enriched = yield* enrichDraftFx(ruled.draft, rates, fxFetchEnabled);
      return { kind: "draft" as const, draft: enriched, aiUsed: false, aiAvailable };
    }

    // If rules weren't confident and AI is available, ask ext.agent.complete
    if (aiAvailable) {
      const prompt = buildDraftPrompt({
        members,
        baseCurrency: group.currency,
        callerName: callerMember?.name ?? null,
        text: rawText,
        receiptText: input.receiptText,
        clarification: input.clarification,
        allowQuestion: input.clarification === undefined,
      });
      const aiReceipt = yield* invokeAction("ext.agent.complete", {
        system: prompt.system,
        message: prompt.message,
      });
      if (aiReceipt.status === "succeeded") {
        const replyText = String((aiReceipt.output as { readonly text?: string } | null)?.text ?? "");
        const parsed = parseAiDraftReply(replyText, {
          groupId: group.id,
          members,
          baseCurrency: group.currency,
          callerMemberId,
          today,
          via,
          receiptAsset: null,
          rememberedRates: rates,
          allowQuestion: input.clarification === undefined,
        });
        if (parsed.needsWho) return whoReply(true);
        if (parsed.question !== null && input.clarification === undefined) {
          return { kind: "question" as const, question: parsed.question, partialDraft: parsed.draft, aiUsed: true, aiAvailable };
        }
        if (parsed.draft !== null) {
          const enriched = yield* enrichDraftFx(parsed.draft, rates, fxFetchEnabled);
          return { kind: "draft" as const, draft: enriched, aiUsed: true, aiAvailable };
        }
      }
    }

    // Fall back to rules question or best guess when AI is off or couldn't parse
    if (ruled.question !== null && input.clarification === undefined) {
      return { kind: "question" as const, question: ruled.question, partialDraft: ruled.draft, aiUsed: false, aiAvailable };
    }
    if (ruled.draft !== null) {
      const enriched = yield* enrichDraftFx(ruled.draft, rates, fxFetchEnabled);
      return { kind: "draft" as const, draft: enriched, aiUsed: false, aiAvailable };
    }
    return {
      kind: "question" as const,
      question: "I didn’t catch an amount. Try “Ana paid 30 for lunch” or “12 coffees except Chi”.",
      partialDraft: null,
      aiUsed: false,
      aiAvailable,
    };
  }

  // 5. Receipt scan (photo and/or receiptText)
  if (hasPhoto || hasReceiptText) {
    if (aiAvailable) {
      const prompt = buildDraftPrompt({
        members,
        baseCurrency: group.currency,
        callerName: callerMember?.name ?? null,
        text: rawText || undefined,
        receiptText: input.receiptText,
        clarification: input.clarification,
        allowQuestion: input.clarification === undefined,
      });
      const aiReceipt = yield* invokeAction("ext.agent.complete", {
        system: prompt.system,
        message: prompt.message,
        ...(hasPhoto ? { images: [input.receiptAsset!] } : {}),
      });
      if (aiReceipt.status === "succeeded") {
        const replyText = String((aiReceipt.output as { readonly text?: string } | null)?.text ?? "");
        const parsed = parseAiDraftReply(replyText, {
          groupId: group.id,
          members,
          baseCurrency: group.currency,
          callerMemberId,
          today,
          via: "scan",
          receiptAsset: input.receiptAsset ?? null,
          rememberedRates: rates,
          allowQuestion: input.clarification === undefined,
        });
        if (parsed.needsWho) return whoReply(true);
        if (parsed.question !== null && input.clarification === undefined) {
          return { kind: "question" as const, question: parsed.question, partialDraft: parsed.draft, aiUsed: true, aiAvailable };
        }
        if (parsed.draft !== null) {
          const enriched = yield* enrichDraftFx(parsed.draft, rates, fxFetchEnabled);
          return { kind: "draft" as const, draft: enriched, aiUsed: true, aiAvailable };
        }
      }
    }

    // Fallback if AI is off: try parsing receiptText or text with rules
    const fallbackText = [rawText, input.receiptText ?? ""].filter(Boolean).join(" ").trim();
    if (fallbackText.length > 0) {
      const ruled = parseExpenseRules(fallbackText, {
        groupId: group.id,
        members,
        baseCurrency: group.currency,
        callerMemberId,
        today,
        rememberedRates: rates,
        via: "scan",
        receiptAsset: input.receiptAsset ?? null,
      });
      if (ruled.draft !== null) {
        const enriched = yield* enrichDraftFx(ruled.draft, rates, fxFetchEnabled);
        return { kind: "draft" as const, draft: enriched, aiUsed: false, aiAvailable };
      }
    }

    return {
      kind: "question" as const,
      question: aiAvailable
        ? "Could not read the receipt total. How much was it?"
        : "AI is off on this host, so receipts cannot be read automatically. Enter the amount and description to attach the photo.",
      partialDraft: null,
      aiUsed: false,
      aiAvailable,
    };
  }

  return yield* Effect.fail(coded("invalid_input", "Provide text, receiptAsset, or structured input"));
});

interface AddInput {
  readonly groupId: string;
  readonly description: string;
  readonly date?: string;
  readonly origAmount: number;
  readonly origCurrency?: string;
  readonly fxRate?: number;
  readonly fxDate?: string;
  readonly fxSource?: FxRateSource;
  readonly amount?: number;
  readonly payerId: string;
  readonly category?: string;
  readonly via?: ExpenseVia;
  readonly kind?: ExpenseKind;
  readonly shares: readonly { readonly memberId: string; readonly weight?: number }[];
  readonly receiptAsset?: string;
  readonly items?: readonly { readonly text: string; readonly amount: number; readonly memberIds?: readonly string[] }[];
}

const addEffect = Effect.fn("ext.kitty.add")(function* (input: AddInput) {
  const { group, members } = yield* loadGroupContext(input.groupId);
  if (!members.some((m) => m.id === input.payerId)) {
    return yield* Effect.fail(coded("invalid_input", `Payer ${input.payerId} is not a member of group ${group.id}`));
  }
  const origCurrency = (input.origCurrency ?? group.currency).toUpperCase();
  if (!Number.isInteger(input.origAmount) || input.origAmount <= 0) {
    return yield* Effect.fail(coded("invalid_input", "origAmount must be a positive integer in minor units"));
  }
  const origAmount = input.origAmount;
  const fxRate = input.fxRate ?? 1;
  if (!Number.isFinite(fxRate) || fxRate <= 0) {
    return yield* Effect.fail(coded("invalid_input", "fxRate must be a positive number"));
  }
  const today = todayIso();
  const date = input.date ?? today;
  const fxDate = input.fxDate ?? date.slice(0, 10);
  if (input.amount !== undefined && (!Number.isInteger(input.amount) || input.amount <= 0)) {
    return yield* Effect.fail(coded("invalid_input", "amount must be a positive integer in minor units"));
  }
  const amount =
    input.amount !== undefined
      ? input.amount
      : convertMinorUnits(origAmount, origCurrency, group.currency, fxRate);
  if (!Number.isInteger(amount) || amount <= 0) {
    return yield* Effect.fail(coded("invalid_input", "amount must be a positive integer in minor units"));
  }
  if (input.shares.length === 0) {
    return yield* Effect.fail(coded("invalid_input", "At least one share is required"));
  }
  for (const s of input.shares) {
    if (!members.some((m) => m.id === s.memberId)) {
      return yield* Effect.fail(coded("invalid_input", `Share member ${s.memberId} is not in group ${group.id}`));
    }
  }

  const computedShares = computeWeightedShares(
    amount,
    input.shares.map((s) => ({ memberId: s.memberId, weight: s.weight ?? 1 })),
    input.payerId,
  );

  const person = yield* currentPerson();
  const callerMember = matchMemberForPerson(person, members);
  const category = (
    ["Food", "Transport", "Stay", "Groceries", "Fun", "Other", "Settle"].includes(input.category ?? "")
      ? input.category
      : "Other"
  ) as ExpenseCategory;

  const fxSource: FxRateSource =
    input.fxSource ??
    (origCurrency === group.currency.toUpperCase() ? "same-currency" : "manual");

  const batch = buildAddExpenseBatch({
    groupId: group.id,
    description: input.description.trim() || "Expense",
    date,
    amount,
    origAmount,
    origCurrency,
    baseCurrency: group.currency,
    fxRate,
    fxDate,
    fxSource,
    payerId: input.payerId,
    category,
    via: input.via ?? (input.receiptAsset ? "scan" : "chat"),
    kind: input.kind ?? "expense",
    createdById: callerMember?.id ?? null,
    receiptAsset: input.receiptAsset ?? null,
    members,
    shares: computedShares,
    ...(input.items !== undefined ? { items: input.items } : {}),
  });

  const receipt = yield* invokeAction("node.batch", { calls: batch.calls });
  if (receipt.status === "failed") {
    return yield* Effect.fail(coded(receipt.code, receipt.message, receipt.details));
  }

  return {
    expenseId: batch.expenseId,
    shareIds: batch.shareIds,
    itemIds: batch.itemIds,
    amount,
    currency: group.currency,
  };
});

interface EditInput {
  readonly expenseId: string;
  readonly via?: EditVia;
  readonly prompt?: string;
  readonly patch: {
    readonly description?: string;
    readonly date?: string;
    readonly amount?: number;
    readonly origAmount?: number;
    readonly origCurrency?: string;
    readonly fxRate?: number;
    readonly fxDate?: string;
    readonly fxSource?: FxRateSource;
    readonly payerId?: string;
    readonly category?: string;
    readonly shares?: readonly { readonly memberId: string; readonly weight?: number }[];
  };
}

const editEffect = Effect.fn("ext.kitty.edit")(function* (input: EditInput) {
  const context = yield* loadExpenseWithParentGroup(input.expenseId);
  const { expense, groupId, members, baseCurrency } = context;
  if (groupId === null) {
    return yield* Effect.fail(
      coded("invalid_input", `Expense ${expense.id} is not attached to a #kitty-group`),
    );
  }
  const person = yield* currentPerson();
  const callerMember = matchMemberForPerson(person, members);
  const whoName = callerMember?.name ?? person?.name ?? "Person";

  const normalized = normalizeEditPatch({
    expense,
    rawPatch: input.patch,
    members,
    baseCurrency,
    groupId,
  });
  if (!normalized.ok) {
    return yield* Effect.fail(coded("invalid_input", normalized.error));
  }

  const batch = buildEditExpenseBatch({
    ...context,
    patch: normalized.patch,
    kind: "edit",
    via: input.via ?? "person",
    whoId: callerMember?.id ?? null,
    whoName,
    when: nowIso(),
    prompt: input.prompt ?? null,
  });

  if (batch === null) {
    return yield* Effect.fail(coded("invalid_input", "No fields changed"));
  }

  const receipt = yield* invokeAction("node.batch", { calls: batch.calls });
  if (receipt.status === "failed") {
    return yield* Effect.fail(coded(receipt.code, receipt.message, receipt.details));
  }

  return {
    expenseId: expense.id,
    editId: batch.editId,
    changes: batch.changes,
    summary: batch.summary,
  };
});

const revertEffect = Effect.fn("ext.kitty.revert")(function* (input: {
  readonly expenseId: string;
  readonly editId: string;
}) {
  const context = yield* loadExpenseWithParentGroup(input.expenseId);
  const { expense, groupId, members } = context;
  if (groupId === null) {
    return yield* Effect.fail(
      coded("invalid_input", `Expense ${expense.id} is not attached to a #kitty-group`),
    );
  }
  const target = expense.edits.find((ed) => ed.id === input.editId);
  if (target === undefined) {
    return yield* Effect.fail(coded("not_found", `Edit record ${input.editId} not found on expense ${expense.id}`));
  }

  const patch: ExpensePatch = {};

  for (const ch of target.changes) {
    if (ch.field === "description" && typeof ch.old === "string") patch.description = ch.old;
    else if (ch.field === "date" && typeof ch.old === "string") patch.date = ch.old;
    else if (ch.field === "amount" && typeof ch.old === "number") patch.amount = ch.old;
    else if (ch.field === "origAmount" && typeof ch.old === "number") patch.origAmount = ch.old;
    else if (ch.field === "origCurrency" && typeof ch.old === "string") patch.origCurrency = ch.old;
    else if (ch.field === "fxRate" && typeof ch.old === "number") patch.fxRate = ch.old;
    else if (ch.field === "fxDate" && typeof ch.old === "string") patch.fxDate = ch.old;
    else if (
      ch.field === "fxSource" &&
      (ch.old === "frankfurter" ||
        ch.old === "group-last" ||
        ch.old === "manual" ||
        ch.old === "same-currency")
    ) {
      patch.fxSource = ch.old;
    }
    else if (ch.field === "payerId" && typeof ch.old === "string") patch.payerId = ch.old;
    else if (ch.field === "category" && typeof ch.old === "string") {
      patch.category = ch.old as ExpenseCategory;
    } else if (ch.field === "voided" && typeof ch.old === "boolean") patch.voided = ch.old;
    else if (ch.field === "shares" && typeof ch.old === "object" && ch.old !== null) {
      // A repaired split may have recorded more than one row for a member.
      const amounts = new Map<NodeId, number>();
      const saved = ch.previousShares;
      if (Array.isArray(saved) && saved.every((row) => Number.isInteger(row?.amount))) {
        for (const { memberId, amount } of saved) {
          amounts.set(memberId, (amounts.get(memberId) ?? 0) + amount);
        }
      }
      patch.shares = Object.entries(ch.old).map(([memberId, weight]) => {
        const amount = amounts.get(memberId);
        return {
          memberId,
          weight: Number(weight) > 0 ? Number(weight) : 1,
          ...(amount === undefined ? {} : { amount }),
        };
      });
    }
  }

  const person = yield* currentPerson();
  const callerMember = matchMemberForPerson(person, members);
  const whoName = callerMember?.name ?? person?.name ?? "Person";

  const batch = buildEditExpenseBatch({
    ...context,
    patch,
    kind: "revert",
    via: "person",
    whoId: callerMember?.id ?? null,
    whoName,
    when: nowIso(),
    prompt: `Reverted: ${target.summary}`,
    revertsEditId: target.id,
  });

  if (batch === null) {
    return yield* Effect.fail(coded("conflict", "Expense is already back to how it was before that edit"));
  }

  const receipt = yield* invokeAction("node.batch", { calls: batch.calls });
  if (receipt.status === "failed") {
    return yield* Effect.fail(coded(receipt.code, receipt.message, receipt.details));
  }

  return {
    expenseId: expense.id,
    editId: batch.editId,
    revertedEditId: target.id,
    changes: batch.changes,
    summary: batch.summary,
  };
});

const voidEffect = Effect.fn("ext.kitty.void")(function* (input: {
  readonly expenseId: string;
  readonly via?: EditVia;
  readonly prompt?: string;
}) {
  const context = yield* loadExpenseWithParentGroup(input.expenseId);
  const { expense, groupId, members } = context;
  if (groupId === null) {
    return yield* Effect.fail(
      coded("invalid_input", `Expense ${expense.id} is not attached to a #kitty-group`),
    );
  }
  if (expense.voided) {
    return yield* Effect.fail(coded("conflict", `Expense ${expense.id} is already voided`));
  }
  const person = yield* currentPerson();
  const callerMember = matchMemberForPerson(person, members);
  const whoName = callerMember?.name ?? person?.name ?? "Person";

  const batch = buildEditExpenseBatch({
    ...context,
    patch: { voided: true },
    kind: "void",
    via: input.via ?? "person",
    whoId: callerMember?.id ?? null,
    whoName,
    when: nowIso(),
    prompt: input.prompt ?? null,
  });
  if (batch === null) {
    return yield* Effect.fail(coded("conflict", `Expense ${expense.id} is already voided`));
  }

  const receipt = yield* invokeAction("node.batch", { calls: batch.calls });
  if (receipt.status === "failed") {
    return yield* Effect.fail(coded(receipt.code, receipt.message, receipt.details));
  }
  return { expenseId: expense.id, editId: batch.editId, voided: true };
});

const restoreEffect = Effect.fn("ext.kitty.restore")(function* (input: {
  readonly expenseId: string;
  readonly via?: EditVia;
  readonly prompt?: string;
}) {
  const context = yield* loadExpenseWithParentGroup(input.expenseId);
  const { expense, groupId, members } = context;
  if (groupId === null) {
    return yield* Effect.fail(
      coded("invalid_input", `Expense ${expense.id} is not attached to a #kitty-group`),
    );
  }
  if (!expense.voided) {
    return yield* Effect.fail(coded("conflict", `Expense ${expense.id} is not voided`));
  }
  const person = yield* currentPerson();
  const callerMember = matchMemberForPerson(person, members);
  const whoName = callerMember?.name ?? person?.name ?? "Person";

  const batch = buildEditExpenseBatch({
    ...context,
    patch: { voided: false },
    kind: "restore",
    via: input.via ?? "person",
    whoId: callerMember?.id ?? null,
    whoName,
    when: nowIso(),
    prompt: input.prompt ?? null,
  });
  if (batch === null) {
    return yield* Effect.fail(coded("conflict", `Expense ${expense.id} is not voided`));
  }

  const receipt = yield* invokeAction("node.batch", { calls: batch.calls });
  if (receipt.status === "failed") {
    return yield* Effect.fail(coded(receipt.code, receipt.message, receipt.details));
  }
  return { expenseId: expense.id, editId: batch.editId, voided: false };
});

const settleEffect = Effect.fn("ext.kitty.settle")(function* (input: {
  readonly groupId: string;
  readonly fromMemberId: string;
  readonly toMemberId: string;
  readonly amount: number;
  readonly date?: string;
}) {
  const { group, members } = yield* loadGroupContext(input.groupId);
  if (input.fromMemberId === input.toMemberId) {
    return yield* Effect.fail(coded("invalid_input", "Settle-up payer and recipient must be different members"));
  }
  const fromMember = members.find((m) => m.id === input.fromMemberId);
  const toMember = members.find((m) => m.id === input.toMemberId);
  if (fromMember === undefined || toMember === undefined) {
    return yield* Effect.fail(coded("invalid_input", "Both settle-up members must belong to the group"));
  }
  if (!Number.isInteger(input.amount) || input.amount <= 0) {
    return yield* Effect.fail(coded("invalid_input", "Settle-up amount must be a positive integer in minor units"));
  }
  const amount = input.amount;
  const person = yield* currentPerson();
  const callerMember = matchMemberForPerson(person, members);
  const date = input.date ?? todayIso();

  const batch = buildAddExpenseBatch({
    groupId: group.id,
    description: `${fromMember.name} paid ${toMember.name}`,
    date,
    amount,
    origAmount: amount,
    origCurrency: group.currency,
    baseCurrency: group.currency,
    fxRate: 1,
    fxDate: date.slice(0, 10),
    fxSource: "same-currency",
    payerId: fromMember.id,
    category: "Settle",
    via: "settle-up",
    kind: "transfer",
    createdById: callerMember?.id ?? null,
    receiptAsset: null,
    members,
    shares: [{ memberId: toMember.id, weight: 1, amount }],
  });

  const receipt = yield* invokeAction("node.batch", { calls: batch.calls });
  if (receipt.status === "failed") {
    return yield* Effect.fail(coded(receipt.code, receipt.message, receipt.details));
  }

  return {
    expenseId: batch.expenseId,
    shareId: batch.shareIds[0] ?? "",
    fromMemberId: fromMember.id,
    toMemberId: toMember.id,
    amount,
    currency: group.currency,
  };
});

const askEffect = Effect.fn("ext.kitty.ask")(function* (input: {
  readonly groupId: string;
  readonly question: string;
  readonly expenseId?: string;
}) {
  const { group, members, expenses } = yield* loadGroupContext(input.groupId);
  const person = yield* currentPerson();
  const callerMember = matchMemberForPerson(person, members);
  const callerMemberId = callerMemberIdFor(person, callerMember, members);
  const nameOf = (id: NodeId) => members.find((m) => m.id === id)?.name ?? id;
  const cur = group.currency;

  const scopedExpense =
    input.expenseId !== undefined
      ? (expenses.find((e) => e.id === input.expenseId) ?? null)
      : null;

  const agentOnHost = yield* actionAvailable("ext.agent.complete");
  const aiSetting = yield* readAiSetting();
  const aiAvailable = agentOnHost && aiSetting;
  const fxFetchEnabled = yield* readFxFetchSetting();

  if (callerMemberId === null && mentionsSelf(input.question, false)) {
    return { kind: "who" as const, answer: WHO_MESSAGE, queryKind: "who" as const, data: null, references: [], aiUsed: false, aiAvailable };
  }

  let aiUsed = false;
  let spec = pickAskQueryByRules(input.question, members, scopedExpense?.id ?? null);

  if (spec === null && aiAvailable) {
    const prompt = buildAskQueryPickerPrompt(input.question, members, scopedExpense);
    const aiReceipt = yield* invokeAction("ext.agent.complete", {
      system: prompt.system,
      message: prompt.message,
    });
    if (aiReceipt.status === "succeeded") {
      aiUsed = true;
      const reply = String((aiReceipt.output as { readonly text?: string } | null)?.text ?? "");
      spec = parseAskQueryReply(reply, members, scopedExpense?.id ?? null);
    }
  }
  spec ??= { kind: "group_summary" };

  const activeExpenses = expenses.filter((e) => !e.voided && e.status === "confirmed");
  const spendingExpenses = activeExpenses.filter((e) => e.kind !== "transfer");
  const balances = computeBalances(
    members.map((m) => m.id),
    activeExpenses,
  );
  const plan = computeSettleUpPlan(balances);

  if (spec.kind === "expense_share" && scopedExpense !== null) {
    const myShare = callerMemberId !== null ? (scopedExpense.shares.find((s) => s.memberId === callerMemberId)?.amount ?? 0) : 0;
    const splitNames = scopedExpense.shares.map((s) => `${nameOf(s.memberId)} (${formatMinor(s.amount, cur)})`).join(", ");
    const answer =
      `${scopedExpense.description}: ${formatMinor(scopedExpense.amount, cur)} paid by ${nameOf(scopedExpense.payerId)}, split ${splitNames}.` +
      (callerMemberId === null ? "" : myShare > 0 ? ` Your share is ${formatMinor(myShare, cur)}.` : " You are not in this split.") +
      (scopedExpense.voided ? " It is voided, so it does not count toward balances." : "");
    return {
      answer,
      queryKind: spec.kind,
      data: { expenseId: scopedExpense.id, amount: scopedExpense.amount, yourShare: myShare },
      references: [{ id: scopedExpense.id, description: scopedExpense.description }],
      aiUsed,
      aiAvailable,
    };
  }

  if (spec.kind === "settle_plan") {
    const answer =
      plan.length === 0
        ? "Everyone is square. Nothing to pay."
        : `${plan.length} ${plan.length === 1 ? "payment" : "payments"} squares everyone: ` +
          plan.map((t) => `${nameOf(t.fromMemberId)} → ${nameOf(t.toMemberId)} ${formatMinor(t.amount, cur)}`).join(", ") +
          ".";
    return {
      answer,
      queryKind: spec.kind,
      data: { plan, currency: cur },
      references: activeExpenses.map((e) => ({ id: e.id, description: e.description })),
      aiUsed,
      aiAvailable,
    };
  }

  if (spec.kind === "balances") {
    const lines = balances.map(
      (b) => `${nameOf(b.memberId)}: ${formatMinor(b.net, cur, { signed: true })}`,
    );
    return {
      answer: lines.length === 0 ? "No members in this group yet." : `Current balances: ${lines.join(", ")}.`,
      queryKind: spec.kind,
      data: { balances, currency: cur },
      references: activeExpenses.map((e) => ({ id: e.id, description: e.description })),
      aiUsed,
      aiAvailable,
    };
  }

  if (spec.kind === "category_total") {
    const matched = spendingExpenses.filter((e) => e.category === spec.category);
    const total = matched.reduce((acc, e) => acc + e.amount, 0);
    const answer = `${formatMinor(total, cur)} on ${spec.category.toLowerCase()} so far, across ${matched.length} ${matched.length === 1 ? "expense" : "expenses"}.`;
    return {
      answer,
      queryKind: spec.kind,
      data: { category: spec.category, total, count: matched.length, currency: cur },
      references: matched.map((e) => ({ id: e.id, description: e.description })),
      aiUsed,
      aiAvailable,
    };
  }

  if (spec.kind === "member_summary") {
    const bal = balances.find((b) => b.memberId === spec.memberId);
    const name = nameOf(spec.memberId);
    if (bal === undefined) {
      return {
        answer: `${name} has no activity yet.`,
        queryKind: spec.kind,
        data: { memberId: spec.memberId, paid: 0, share: 0, net: 0, currency: cur },
        references: [],
        aiUsed,
        aiAvailable,
      };
    }
    const standing =
      bal.net > 0
        ? `owed ${formatMinor(bal.net, cur)}`
        : bal.net < 0
          ? `down ${formatMinor(-bal.net, cur)}`
          : "square";
    const answer = `${name} fronted ${formatMinor(bal.paid, cur)}, has a share of ${formatMinor(bal.share, cur)}, and is ${standing}.`;
    const touched = activeExpenses.filter(
      (e) => e.payerId === spec.memberId || e.shares.some((s) => s.memberId === spec.memberId),
    );
    return {
      answer,
      queryKind: spec.kind,
      data: { ...bal, currency: cur },
      references: touched.map((e) => ({ id: e.id, description: e.description })),
      aiUsed,
      aiAvailable,
    };
  }

  // Default: group_summary
  const total = spendingExpenses.reduce((acc, e) => acc + e.amount, 0);
  if (spendingExpenses.length === 0) {
    return {
      answer: "Nothing logged yet.",
      queryKind: "group_summary" as const,
      data: { total: 0, count: 0, currency: cur },
      references: [],
      aiUsed,
      aiAvailable,
    };
  }
  const perHead = members.length > 0 ? Math.round(total / members.length) : total;
  const biggest = [...spendingExpenses].sort((a, b) => b.amount - a.amount)[0]!;
  const answer = `${formatMinor(total, cur)} spent across ${spendingExpenses.length} ${spendingExpenses.length === 1 ? "expense" : "expenses"} (${formatMinor(perHead, cur)} a head). Biggest item: ${biggest.description} (${formatMinor(biggest.amount, cur)}).`;
  return {
    answer,
    queryKind: "group_summary" as const,
    data: { total, perHead, count: spendingExpenses.length, biggestId: biggest.id, currency: cur },
    references: spendingExpenses.map((e) => ({ id: e.id, description: e.description })),
    aiUsed,
    aiAvailable,
  };
});

const whoamiEffect = Effect.fn("ext.kitty.whoami")(function* (input: { readonly groupId?: string }) {
  const person = yield* currentPerson();
  let member: KittyMember | null = null;
  if (input.groupId !== undefined) {
    const { members } = yield* loadGroupMembers(input.groupId);
    member = matchMemberForPerson(person, members);
  }
  return {
    person: person === null ? null : { id: person.id, name: person.name, provider: person.provider },
    member,
  };
});

const writeOrFail = Effect.fn("kitty.writeOrFail")(function* (action: string, input: Readonly<Record<string, unknown>>) {
  const receipt = yield* invokeAction(action, input);
  if (receipt.status === "failed") return yield* Effect.fail(coded(receipt.code, receipt.message, receipt.details));
});

const claimEffect = Effect.fn("ext.kitty.claim")(function* (input: { readonly groupId: string; readonly memberId?: string }) {
  const person = yield* currentPerson();
  if (!isKnownPerson(person)) return yield* Effect.fail(coded("forbidden", NO_IDENTITY_MESSAGE));
  const { group, members } = yield* loadGroupMembers(input.groupId);
  const existingMine = members.find((m) => m.personId === person.id);
  if (input.memberId === undefined) {
    if (existingMine !== undefined) return yield* Effect.fail(coded("conflict", `You are already linked to ${existingMine.name} in ${group.name}.`));
    const memberId = makeKittyNodeId("mem");
    const memberName = person.name.trim() || displayPersonId(person.id);
    const link = { field: KITTY_FIELDS.personId, value: { t: "str", v: person.id } };
    const inGroup = { field: KITTY_FIELDS.members, value: { t: "ref", v: memberId } };
    yield* writeOrFail("node.batch", {
      calls: [
        { action: "node.add", input: { id: memberId, text: memberName, parent: null, tags: [KITTY_TAGS.member], props: [link] } },
        { action: "node.update", input: { id: group.id, setProps: [inGroup] } },
      ],
    });
    return { groupId: group.id, memberId, memberName, personId: person.id, created: true };
  }
  const target = members.find((m) => m.id === input.memberId);
  if (target === undefined) return yield* Effect.fail(coded("not_found", `Member ${input.memberId} is not in group ${group.name}.`));
  if (target.personId === person.id) return { groupId: group.id, memberId: target.id, memberName: target.name, personId: person.id, created: false };
  const occupied = (id: string) => coded("conflict", `${target.name} is already claimed by ${displayPersonId(id)}.`);
  if (target.personId !== null) return yield* Effect.fail(occupied(target.personId));
  if (existingMine !== undefined) return yield* Effect.fail(coded("conflict", `You are already linked to ${existingMine.name} in ${group.name}.`));
  const claim = yield* invokeAction("node.update", {
    id: target.id,
    requireUnset: [KITTY_FIELDS.personId],
    setProps: [{ field: KITTY_FIELDS.personId, value: { t: "str", v: person.id } }],
  });
  if (claim.status === "failed") {
    if (claim.code === "conflict") {
      const winner = decodeMember((yield* getSubtree(target.id, 0)).root).personId;
      if (winner !== null) return yield* Effect.fail(occupied(winner));
    }
    return yield* Effect.fail(coded(claim.code, claim.message, claim.details));
  }
  return { groupId: group.id, memberId: target.id, memberName: target.name, personId: person.id, created: false };
});

const unclaimEffect = Effect.fn("ext.kitty.unclaim")(function* (input: { readonly groupId: string }) {
  const person = yield* currentPerson();
  if (!isKnownPerson(person)) return yield* Effect.fail(coded("forbidden", NO_IDENTITY_MESSAGE));
  const { group, members } = yield* loadGroupMembers(input.groupId);
  const mine = members.filter((m) => m.personId === person.id);
  if (mine.length === 0) return yield* Effect.fail(coded("conflict", `You are not linked to any member in ${group.name}.`));
  const link = { field: KITTY_FIELDS.personId, value: { t: "str", v: person.id } };
  yield* writeOrFail("node.batch", {
    calls: mine.map(({ id }) => ({ action: "node.update", input: { id, unsetProps: [link] } })),
  });
  return { groupId: group.id, memberIds: mine.map((m) => m.id), unclaimed: true };
});

export default definePlugin({
  name: declaration.name,
  namespace: extensionNamespace(declaration.name),
  apply: (ctx) =>
    Effect.all(
      [
        ctx.plugin(declarationPlugin(declaration)),
        ctx.contribute(
          ActionPoint,
          provideAction({
            id: "draft",
            title: "Draft a Kitty expense or edit",
            description:
              "Parse a sentence, receipt photo, or edit instruction into an unsaved draft or proposed change. Rules first; falls back to ext.agent.complete when available. Never writes to the ledger.",
            mode: { kind: "read" },
            callers: ["person", "program", "capture-device"],
            inputSchema: DraftInputSchema,
            outputSchema: AnyOutputSchema,
            effect: draftEffect,
          }),
        ),
        ctx.contribute(
          ActionPoint,
          provideAction({
            id: "add",
            title: "Add a confirmed Kitty expense",
            description:
              "Write a confirmed #kitty-expense with its #kitty-share (and optional #kitty-item) children in one transaction. Requires a person's approval.",
            mode: { kind: "write", approval: "required" },
            inputSchema: AddInputSchema,
            outputSchema: AnyOutputSchema,
            effect: addEffect,
          }),
        ),
        ctx.contribute(
          ActionPoint,
          provideAction({
            id: "edit",
            title: "Edit a confirmed Kitty expense",
            description:
              "Update fields and/or shares on a confirmed #kitty-expense and append a #kitty-edit audit record in the same transaction. Requires a person's approval.",
            mode: { kind: "write", approval: "required" },
            inputSchema: EditInputSchema,
            outputSchema: AnyOutputSchema,
            effect: editEffect,
          }),
        ),
        ctx.contribute(
          ActionPoint,
          provideAction({
            id: "revert",
            title: "Revert a Kitty edit record",
            description:
              "Undo a previous #kitty-edit by applying its inverse changes and recording a new revert #kitty-edit in the same transaction. Requires a person's approval.",
            mode: { kind: "write", approval: "required" },
            inputSchema: RevertInputSchema,
            outputSchema: AnyOutputSchema,
            effect: revertEffect,
          }),
        ),
        ctx.contribute(
          ActionPoint,
          provideAction({
            id: "void",
            title: "Void a Kitty expense",
            description:
              "Mark a #kitty-expense as voided with a #kitty-edit record so it stays listed in the ledger but leaves balances. Requires a person's approval.",
            mode: { kind: "write", approval: "required" },
            inputSchema: VoidRestoreInputSchema,
            outputSchema: AnyOutputSchema,
            effect: voidEffect,
          }),
        ),
        ctx.contribute(
          ActionPoint,
          provideAction({
            id: "restore",
            title: "Restore a voided Kitty expense",
            description:
              "Restore a voided #kitty-expense with a #kitty-edit record so it counts toward balances again. Requires a person's approval.",
            mode: { kind: "write", approval: "required" },
            inputSchema: VoidRestoreInputSchema,
            outputSchema: AnyOutputSchema,
            effect: restoreEffect,
          }),
        ),
        ctx.contribute(
          ActionPoint,
          provideAction({
            id: "settle",
            title: "Record a Kitty settle-up transfer",
            description:
              "Log a settle-up transfer (#kitty-expense of kind transfer with one payer and one share) in one transaction. Requires a person's approval.",
            mode: { kind: "write", approval: "required" },
            inputSchema: SettleInputSchema,
            outputSchema: AnyOutputSchema,
            effect: settleEffect,
          }),
        ),
        ctx.contribute(
          ActionPoint,
          provideAction({
            id: "ask",
            title: "Ask the Kitty ledger",
            description:
              "Answer a question about a group's expenses, balances, or settle-up plan. Numbers are always computed by kb, never by an LLM.",
            mode: { kind: "read" },
            inputSchema: AskInputSchema,
            outputSchema: AnyOutputSchema,
            effect: askEffect,
          }),
        ),
        ctx.contribute(
          ActionPoint,
          provideAction({
            id: "whoami",
            title: "Resolve current kb person to Kitty member",
            description:
              "Return the current kb person (from currentPerson()) and their matching #kitty-member in a group.",
            mode: { kind: "read" },
            inputSchema: WhoamiInputSchema,
            outputSchema: AnyOutputSchema,
            effect: whoamiEffect,
          }),
        ),
        ctx.contribute(
          ActionPoint,
          provideAction({
            id: "claim",
            title: "Claim a Kitty member as yourself",
            description:
              "Link the signed-in person (from currentPerson()) to an unclaimed #kitty-member in a group, or create a new member linked to them when memberId is omitted.",
            mode: { kind: "write" },
            callers: CLAIM_CALLERS,
            inputSchema: ClaimInputSchema,
            outputSchema: AnyOutputSchema,
            effect: claimEffect,
          }),
        ),
        ctx.contribute(
          ActionPoint,
          provideAction({
            id: "unclaim",
            title: "Unlink yourself from a Kitty member",
            description:
              "Remove the signed-in person's link (kitty.f.personId) from their own #kitty-member in a group.",
            mode: { kind: "write" },
            callers: CLAIM_CALLERS,
            inputSchema: UnclaimInputSchema,
            outputSchema: AnyOutputSchema,
            effect: unclaimEffect,
          }),
        ),
      ],
      { discard: true },
    ),
});
