import { useNode, type ViewProps } from "kb-ext-sdk/page";
import { formatMinor } from "../money.ts";
import { KITTY_FIELDS, type ExpenseCategory } from "../schema.ts";
import { CATEGORY_COLORS, tagChipStyle } from "./styles.ts";

/**
 * Tag row view for `#kitty-expense` nodes inside kb's outline:
 * keeps the row's own editable text (`host.row.text`) beside payer, category chip,
 * voided marker, and formatted amount in tabular numerals.
 */
export function ExpenseRow({ host }: ViewProps<unknown>) {
  const rowId = host.placement === "row" ? host.row.id : undefined;
  const node = useNode(rowId);
  const parentNode = useNode(node?.parent ?? undefined);
  const payerRef = node?.props[KITTY_FIELDS.payer]?.[0];
  const payerId = payerRef?.t === "ref" ? payerRef.v : undefined;
  const payerNode = useNode(payerId);

  if (host.placement !== "row") return null;

  const amtProp = node?.props[KITTY_FIELDS.amount]?.[0];
  const amount = amtProp?.t === "num" ? amtProp.v : null;
  const origAmtProp = node?.props[KITTY_FIELDS.origAmount]?.[0];
  const origAmount = origAmtProp?.t === "num" ? origAmtProp.v : amount;
  const origCurProp = node?.props[KITTY_FIELDS.origCurrency]?.[0];
  const origCurrency = origCurProp?.t === "str" ? origCurProp.v : null;
  const groupCurProp = parentNode?.props[KITTY_FIELDS.currency]?.[0];
  const baseCurrency =
    groupCurProp?.t === "str" ? groupCurProp.v : (origCurrency ?? "EUR");
  const isForeign =
    origCurrency !== null && origCurrency !== baseCurrency && origAmount !== null;
  const catProp = node?.props[KITTY_FIELDS.category]?.[0];
  const cat = (catProp?.t === "str" ? catProp.v : "Other") as ExpenseCategory;
  const voidProp = node?.props[KITTY_FIELDS.voided]?.[0];
  const voided = voidProp?.t === "bool" && voidProp.v;
  const receiptProp = node?.props[KITTY_FIELDS.receipt]?.[0];
  const hasReceipt = receiptProp?.t === "str" && receiptProp.v.length > 0;

  return (
    <div
      data-kitty-expense-row={host.row.id}
      style={{
        display: "flex",
        alignItems: "center",
        gap: "10px",
        minWidth: 0,
        padding: "2px 0",
        opacity: voided ? 0.55 : 1,
      }}
    >
      <div
        style={{
          flex: "1 1 auto",
          minWidth: 0,
          textDecoration: voided ? "line-through" : "none",
        }}
      >
        {host.row.text}
      </div>
      {payerNode && (
        <span
          style={{
            fontSize: "var(--type-meta, 12px)",
            color: "var(--muted-foreground)",
            whiteSpace: "nowrap",
          }}
        >
          {payerNode.text}
        </span>
      )}
      {hasReceipt && (
        <span
          title="Has receipt"
          style={{
            fontSize: "var(--type-caption, 10px)",
            color: "var(--faint-foreground)",
          }}
        >
          receipt
        </span>
      )}
      {voided && (
        <span
          style={{
            fontSize: "var(--type-caption, 10px)",
            color: "var(--destructive)",
            fontWeight: 500,
          }}
        >
          voided
        </span>
      )}
      <span style={tagChipStyle(CATEGORY_COLORS[cat] ?? CATEGORY_COLORS.Other)}>
        <span style={{ opacity: 0.6 }}>#</span>
        {cat.toLowerCase()}
      </span>
      {amount !== null && (
        <span
          style={{
            display: "inline-flex",
            alignItems: "baseline",
            gap: "5px",
            fontVariantNumeric: "tabular-nums",
            whiteSpace: "nowrap",
          }}
        >
          {isForeign && (
            <span
              style={{
                fontSize: "var(--type-caption, 11px)",
                color: "var(--faint-foreground)",
                textDecoration: voided ? "line-through" : "none",
              }}
            >
              {formatMinor(origAmount, origCurrency)}
            </span>
          )}
          <span
            style={{
              fontWeight: 600,
              fontSize: "var(--type-ui, 13px)",
              textDecoration: voided ? "line-through" : "none",
            }}
          >
            {formatMinor(amount, baseCurrency)}
          </span>
        </span>
      )}
    </div>
  );
}
