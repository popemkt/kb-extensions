import type { NodeId } from "kb-ext-sdk";

export const KITTY_EXTENSION_NAME = "kitty";
export const KITTY_EXTENSION_NODE = "sys.extension.kitty";

/** The six Kitty domain tags. */
export const KITTY_TAGS = {
  group: "kitty.tag.group",
  member: "kitty.tag.member",
  expense: "kitty.tag.expense",
  share: "kitty.tag.share",
  item: "kitty.tag.item",
  edit: "kitty.tag.edit",
} as const;

/** All Kitty fields (group, member, expense, share, item, edit). */
export const KITTY_FIELDS = {
  // #kitty-group
  dates: "kitty.f.dates",
  currency: "kitty.f.currency",
  members: "kitty.f.members",
  // #kitty-member
  personId: "kitty.f.personId",
  payHandle: "kitty.f.payHandle",
  // #kitty-expense
  date: "kitty.f.date",
  amount: "kitty.f.amount",
  origAmount: "kitty.f.origAmount",
  origCurrency: "kitty.f.origCurrency",
  fxRate: "kitty.f.fxRate",
  fxDate: "kitty.f.fxDate",
  fxSource: "kitty.f.fxSource",
  payer: "kitty.f.payer",
  category: "kitty.f.category",
  via: "kitty.f.via",
  kind: "kitty.f.kind",
  status: "kitty.f.status",
  voided: "kitty.f.voided",
  receipt: "kitty.f.receipt",
  createdBy: "kitty.f.createdBy",
  // #kitty-share
  expense: "kitty.f.expense",
  member: "kitty.f.member",
  weight: "kitty.f.weight",
  exactAmount: "kitty.f.exactAmount",
  shareAmount: "kitty.f.shareAmount",
  // #kitty-item (receipt line; data model in MVP, per-item split is Next)
  itemAmount: "kitty.f.itemAmount",
  itemMembers: "kitty.f.itemMembers",
  // #kitty-edit
  editWho: "kitty.f.editWho",
  editWhoName: "kitty.f.editWhoName",
  editWhen: "kitty.f.editWhen",
  editVia: "kitty.f.editVia",
  editChanges: "kitty.f.editChanges",
  editPrompt: "kitty.f.editPrompt",
  editKind: "kitty.f.editKind",
  revertsEdit: "kitty.f.revertsEdit",
} as const;

/** The fields Kitty seeds on each ledger row. */
const F = KITTY_FIELDS;
export const LEDGER_FIELDS = {
  expense: [
    F.date, F.amount, F.origAmount, F.origCurrency, F.fxRate, F.fxDate, F.fxSource,
    F.payer, F.category, F.via, F.kind, F.status, F.voided, F.receipt, F.createdBy,
  ],
  share: [F.expense, F.member, F.weight, F.exactAmount, F.shareAmount],
  edit: [F.expense, F.editWho, F.editWhoName, F.editWhen, F.editVia, F.editChanges, F.editPrompt, F.editKind, F.revertsEdit],
} as const;

/** Settings fields attached to sys.extension.kitty via sys.f.configures. */
export const KITTY_SETTINGS = {
  defaultCurrency: "kitty.s.defaultCurrency",
  aiEnabled: "kitty.s.aiEnabled",
  fxFetchEnabled: "kitty.s.fxFetchEnabled",
  defaultGroup: "kitty.s.defaultGroup",
} as const;

export const KITTY_CATEGORIES = [
  "Food",
  "Transport",
  "Stay",
  "Groceries",
  "Fun",
  "Other",
] as const;

export type ExpenseCategory = (typeof KITTY_CATEGORIES)[number] | "Settle";
export type ExpenseVia = "chat" | "scan" | "voice" | "settle-up";
export type ExpenseKind = "expense" | "transfer";
export type ExpenseStatus = "draft" | "confirmed";
export type EditVia = "agent" | "person" | "settle-up";
export type EditKind = "edit" | "revert" | "void" | "restore";
export type SplitMode = "equal" | "shares";
export type FxRateSource = "frankfurter" | "group-last" | "manual" | "same-currency";

export interface KittyMember {
  readonly id: NodeId;
  readonly name: string;
  readonly personId: string | null;
  readonly payHandle: string | null;
}

export interface KittyShare {
  readonly expenseId: NodeId | null;
  readonly id: NodeId;
  readonly memberId: NodeId;
  readonly weight: number | null;
  readonly exactAmount: number | null;
  readonly amount: number;
}

export interface KittyReceiptItem {
  readonly id: NodeId;
  readonly text: string;
  readonly amount: number;
  readonly memberIds: readonly NodeId[];
}

export interface KittyEditChange {
  readonly previousShares?: readonly KittyShare[];
  readonly nextShares?: readonly DraftShareSpec[];
  readonly field: string;
  readonly old: unknown;
  readonly new: unknown;
}

export interface KittyEditRecord {
  readonly id: NodeId;
  readonly summary: string;
  readonly whoId: NodeId | null;
  readonly whoName: string;
  readonly when: string;
  readonly via: EditVia;
  readonly changes: readonly KittyEditChange[];
  readonly prompt: string | null;
  readonly kind: EditKind;
  readonly revertsEditId: NodeId | null;
}

export interface KittyExpense {
  readonly id: NodeId;
  readonly groupId: NodeId | null;
  readonly description: string;
  readonly date: string;
  readonly amount: number;
  readonly origAmount: number;
  readonly origCurrency: string;
  readonly fxRate: number;
  readonly fxDate: string;
  readonly fxSource: FxRateSource;
  readonly payerId: NodeId;
  readonly category: ExpenseCategory;
  readonly via: ExpenseVia;
  readonly kind: ExpenseKind;
  readonly status: ExpenseStatus;
  readonly voided: boolean;
  readonly receipt: string | null;
  readonly createdById: NodeId | null;
  readonly shares: readonly KittyShare[];
  readonly items: readonly KittyReceiptItem[];
  readonly edits: readonly KittyEditRecord[];
}

export interface KittyGroup {
  readonly id: NodeId;
  readonly name: string;
  readonly dates: string;
  readonly currency: string;
  readonly memberIds: readonly NodeId[];
}

export interface DraftShareSpec {
  readonly memberId: NodeId;
  readonly weight: number;
  readonly amount: number;
}

export interface ExpenseDraft {
  readonly groupId: NodeId;
  readonly description: string;
  readonly date: string;
  readonly origAmount: number;
  readonly origCurrency: string;
  readonly fxRate: number;
  readonly fxDate: string;
  readonly fxSource: FxRateSource;
  readonly amount: number;
  readonly baseCurrency: string;
  readonly payerId: NodeId;
  readonly category: ExpenseCategory;
  readonly via: ExpenseVia;
  readonly sourceLabel: "typed" | "scanned" | "spoken";
  readonly splitMode: SplitMode;
  readonly shares: readonly DraftShareSpec[];
  readonly receiptAsset: string | null;
  readonly items: readonly { readonly text: string; readonly amount: number }[];
  readonly doubtfulFields: readonly string[];
}

export interface EditProposal {
  readonly expenseId: NodeId;
  readonly changes: readonly KittyEditChange[];
  readonly patch: {
    readonly description?: string;
    readonly date?: string;
    readonly amount?: number;
    readonly origAmount?: number;
    readonly origCurrency?: string;
    readonly fxRate?: number;
    readonly fxDate?: string;
    readonly fxSource?: FxRateSource;
    readonly payerId?: NodeId;
    readonly category?: ExpenseCategory;
    readonly shares?: readonly { readonly memberId: NodeId; readonly weight: number }[];
    readonly voided?: boolean;
  };
  readonly summary: string;
  readonly prompt: string;
}
