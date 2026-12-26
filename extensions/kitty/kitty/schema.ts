import {
  FIELD_TYPE_OPTIONS,
  Schema,
  defineExtension,
  viewDef,
  viewKey,
  type KbNode,
  type NodeId,
  type PropValue,
} from "kb-ext-sdk";
import {
  KITTY_EXTENSION_NAME,
  KITTY_EXTENSION_NODE,
  KITTY_FIELDS,
  KITTY_SETTINGS,
  KITTY_TAGS,
} from "./model.ts";

export * from "./model.ts";

export const KittyGroupParams = Schema.Struct({
  id: Schema.optional(Schema.String),
});
export type KittyGroupParams = typeof KittyGroupParams.Type;

export const KittyGroupView = viewKey("kitty.group", "Kitty Group", KittyGroupParams, {
  read: (_props, host) => (host === null ? {} : { id: host }),
  write: () => ({}),
});

/** Custom field type for integer minor-unit money amounts, stored as a number. */
export const KITTY_MONEY_TYPE_ID = "kitty.money";
export const KITTY_MONEY_FIELD_TYPE = FIELD_TYPE_OPTIONS.prefix + KITTY_MONEY_TYPE_ID;

const ref = (v: NodeId): PropValue => ({ t: "ref", v });
const showNever: Record<NodeId, PropValue[]> = { "sys.f.show": [ref("sys.show.never")] };
const showTucked: Record<NodeId, PropValue[]> = { "sys.f.show": [ref("sys.show.tucked")] };
const showFilled: Record<NodeId, PropValue[]> = { "sys.f.show": [ref("sys.show.filled")] };

function seedTag(
  id: NodeId,
  text: string,
  color: string,
  fields: readonly NodeId[],
  at: string,
  extra: Record<NodeId, PropValue[]> = {},
): KbNode {
  return {
    id,
    text,
    props: {
      "sys.f.type": [ref("sys.tag")],
      "sys.f.color": [{ t: "str", v: color }],
      ...(fields.length > 0 ? { "sys.f.fields": fields.map(ref) } : {}),
      ...extra,
    },
    children: [],
    createdAt: at,
    updatedAt: at,
  };
}

function seedField(
  id: NodeId,
  text: string,
  fieldType: NodeId,
  cardinality: "one" | "many",
  at: string,
  extra: Record<NodeId, PropValue[]> = {},
): KbNode {
  return {
    id,
    text,
    props: {
      "sys.f.type": [ref("sys.field")],
      "sys.f.fieldType": [ref(fieldType)],
      "sys.f.cardinality": [
        ref(cardinality === "one" ? "sys.cardinality.one" : "sys.cardinality.many"),
      ],
      ...extra,
    },
    children: [],
    createdAt: at,
    updatedAt: at,
  };
}

function seedKittyNodes(at: string): readonly KbNode[] {
  const F = KITTY_FIELDS;
  const T = KITTY_TAGS;
  const S = KITTY_SETTINGS;
  return [
    // Tags
    seedTag(T.group, "kitty-group", "#eab308", [F.dates, F.currency, F.members], at),
    seedTag(T.member, "kitty-member", "#06b6d4", [F.personId, F.payHandle], at),
    seedTag(
      T.expense,
      "kitty-expense",
      "#8b5cf6",
      [
        F.date,
        F.amount,
        F.origAmount,
        F.origCurrency,
        F.fxRate,
        F.fxDate,
        F.fxSource,
        F.payer,
        F.category,
        F.via,
        F.kind,
        F.status,
        F.voided,
        F.receipt,
        F.createdBy,
      ],
      at,
    ),
    seedTag(T.share, "kitty-share", "#22c55e", [F.expense, F.member, F.weight, F.exactAmount, F.shareAmount], at),
    seedTag(T.item, "kitty-item", "#f97316", [F.itemAmount, F.itemMembers], at),
    seedTag(
      T.edit,
      "kitty-edit",
      "#ec4899",
      [F.expense, F.editWho, F.editWhoName, F.editWhen, F.editVia, F.editChanges, F.editPrompt, F.editKind, F.revertsEdit],
      at,
    ),

    // Group fields
    seedField(F.dates, "Dates", "sys.ft.text", "one", at),
    seedField(F.currency, "Currency", "sys.ft.text", "one", at),
    seedField(F.members, "Members", "sys.ft.ref", "many", at, { "sys.f.targetTag": [ref(T.member)] }),

    // Member fields
    seedField(F.personId, "kb person id", "sys.ft.text", "one", at, showNever),
    seedField(F.payHandle, "Pay handle", "sys.ft.text", "one", at, showFilled),

    // Expense fields
    seedField(F.date, "Date", "sys.ft.text", "one", at),
    seedField(F.amount, "Amount", KITTY_MONEY_FIELD_TYPE, "one", at),
    seedField(F.origAmount, "Original amount", KITTY_MONEY_FIELD_TYPE, "one", at, showTucked),
    seedField(F.origCurrency, "Original currency", "sys.ft.text", "one", at, showTucked),
    seedField(F.fxRate, "FX rate", "sys.ft.number", "one", at, showTucked),
    seedField(F.fxDate, "FX rate date", "sys.ft.text", "one", at, showNever),
    seedField(F.fxSource, "FX rate source", "sys.ft.text", "one", at, showNever),
    seedField(F.payer, "Payer", "sys.ft.ref", "one", at, { "sys.f.targetTag": [ref(T.member)] }),
    seedField(F.category, "Category", "sys.ft.text", "one", at),
    seedField(F.via, "Captured via", "sys.ft.text", "one", at, showNever),
    seedField(F.kind, "Expense kind", "sys.ft.text", "one", at, showNever),
    seedField(F.status, "Status", "sys.ft.text", "one", at, showNever),
    seedField(F.voided, "Voided", "sys.ft.checkbox", "one", at, showTucked),
    seedField(F.receipt, "Receipt asset", "sys.ft.text", "one", at, showTucked),
    seedField(F.createdBy, "Created by", "sys.ft.ref", "one", at, {
      "sys.f.targetTag": [ref(T.member)],
      ...showNever,
    }),

    // Share fields
    seedField(F.expense, "Parent expense", "sys.ft.ref", "one", at, {
      "sys.f.targetTag": [ref(T.expense)],
      ...showNever,
    }),
    seedField(F.member, "Share member", "sys.ft.ref", "one", at, {
      "sys.f.targetTag": [ref(T.member)],
      ...showNever,
    }),
    seedField(F.weight, "Share weight", "sys.ft.number", "one", at, showTucked),
    seedField(F.exactAmount, "Exact share", KITTY_MONEY_FIELD_TYPE, "one", at, showTucked),
    seedField(F.shareAmount, "Share amount", KITTY_MONEY_FIELD_TYPE, "one", at, showNever),

    // Receipt item fields
    seedField(F.itemAmount, "Item amount", KITTY_MONEY_FIELD_TYPE, "one", at, showNever),
    seedField(F.itemMembers, "Item members", "sys.ft.ref", "many", at, {
      "sys.f.targetTag": [ref(T.member)],
      ...showNever,
    }),

    // Edit record fields
    seedField(F.editWho, "Edited by", "sys.ft.ref", "one", at, {
      "sys.f.targetTag": [ref(T.member)],
      ...showNever,
    }),
    seedField(F.editWhoName, "Edited by name", "sys.ft.text", "one", at, showNever),
    seedField(F.editWhen, "Edited at", "sys.ft.text", "one", at, showNever),
    seedField(F.editVia, "Edited via", "sys.ft.text", "one", at, showNever),
    seedField(F.editChanges, "Changes JSON", "sys.ft.text", "one", at, showNever),
    seedField(F.editPrompt, "Edit prompt", "sys.ft.text", "one", at, showNever),
    seedField(F.editKind, "Edit kind", "sys.ft.text", "one", at, showNever),
    seedField(F.revertsEdit, "Reverts edit", "sys.ft.ref", "one", at, {
      "sys.f.targetTag": [ref(T.edit)],
      ...showNever,
    }),

    // Settings on sys.extension.kitty
    seedField(S.defaultCurrency, "Default currency", "sys.ft.text", "one", at, {
      "sys.f.configures": [ref(KITTY_EXTENSION_NODE)],
    }),
    seedField(S.aiEnabled, "Use AI for drafts and ledger questions", "sys.ft.checkbox", "one", at, {
      "sys.f.configures": [ref(KITTY_EXTENSION_NODE)],
    }),
    seedField(S.fxFetchEnabled, "Prefill FX rates from Frankfurter (ECB)", "sys.ft.checkbox", "one", at, {
      "sys.f.configures": [ref(KITTY_EXTENSION_NODE)],
    }),
    seedField(S.defaultGroup, "Default group", "sys.ft.ref", "one", at, {
      "sys.f.configures": [ref(KITTY_EXTENSION_NODE)],
      "sys.f.targetTag": [ref(T.group)],
    }),
  ];
}

export const declaration = defineExtension({
  name: KITTY_EXTENSION_NAME,
  label: "Kitty",
  seed: seedKittyNodes,
  declaredOptions: [
    {
      kind: FIELD_TYPE_OPTIONS,
      options: [
        {
          id: KITTY_MONEY_TYPE_ID,
          label: "money",
          chooses: [{ kind: FIELD_TYPE_OPTIONS, id: "number" }],
        },
      ],
    },
  ],
  views: [
    viewDef(KittyGroupView, () => ({
      body: ["Kitty shared-expenses group: balances, settle-up plan, and searchable ledger."],
    })),
  ],
  tagDefaultViews: { [KITTY_TAGS.group]: KittyGroupView },
});
