import { useEffect, useRef, useState } from "react";
import {
  useNode,
  type ParsedValue,
  type ValueKindSpec,
  type ValueSurfaceProps,
} from "kb-ext-sdk/page";
import { currencyDecimals, formatMinor, fromMinorUnits, toMinorUnits } from "../money.ts";
import { KITTY_FIELDS } from "../schema.ts";

function parseMajorToMinor(raw: string, currency: string): ParsedValue {
  const cleaned = raw.trim().replace(/^[^\d.-]+/, "").replace(/,/g, "");
  if (!cleaned) return { ok: false, reason: "Enter an amount" };
  const major = Number(cleaned);
  if (!Number.isFinite(major)) return { ok: false, reason: "Amount must be a number" };
  return { ok: true, value: { t: "num", v: toMinorUnits(major, currency) } };
}

export const MONEY_VALUE_SPEC: ValueKindSpec = {
  editor: "caret",
  text: (value) => (value.t === "num" ? fromMinorUnits(value.v, "EUR").toFixed(2) : ""),
  parse: (text) => parseMajorToMinor(text, "EUR"),
  isBlank: (value) => value.t !== "num",
  layout: "stack",
  follow: () => null,
};

function strProp(
  props: Readonly<Record<string, readonly { readonly t: string; readonly v: unknown }[]>> | undefined,
  fieldId: string,
): string | null {
  const first = props?.[fieldId]?.[0];
  return first?.t === "str" && typeof first.v === "string" && first.v.trim().length > 0
    ? first.v.trim().toUpperCase()
    : null;
}

/**
 * Value surface for Kitty's `kitty.money` field type:
 * stores exact integer minor units (`{ t: "num", v: 36000 }`) while displaying
 * formatted currency (`€360.00`) resolved from the holder node / parent group.
 */
export function MoneySurface({
  value,
  blank,
  editing,
  fieldId,
  field,
  placeholder,
  onEnd,
}: ValueSurfaceProps) {
  const holder = useNode(field.holder ?? undefined);
  const parent = useNode(holder?.parent ?? undefined);
  const grandparent = useNode(parent?.parent ?? undefined);

  const currency = (() => {
    if (fieldId === KITTY_FIELDS.origAmount) {
      return (
        strProp(holder?.props, KITTY_FIELDS.origCurrency) ??
        strProp(parent?.props, KITTY_FIELDS.currency) ??
        "EUR"
      );
    }
    if (fieldId === KITTY_FIELDS.itemAmount) {
      return (
        strProp(parent?.props, KITTY_FIELDS.origCurrency) ??
        strProp(grandparent?.props, KITTY_FIELDS.currency) ??
        "EUR"
      );
    }
    if (fieldId === KITTY_FIELDS.shareAmount || fieldId === KITTY_FIELDS.exactAmount) {
      return (
        strProp(grandparent?.props, KITTY_FIELDS.currency) ??
        strProp(parent?.props, KITTY_FIELDS.origCurrency) ??
        "EUR"
      );
    }
    return (
      strProp(parent?.props, KITTY_FIELDS.currency) ??
      strProp(holder?.props, KITTY_FIELDS.origCurrency) ??
      "EUR"
    );
  })();

  const decimals = currencyDecimals(currency);
  const initialText =
    value.t === "num" ? fromMinorUnits(value.v, currency).toFixed(decimals) : "";
  const [draft, setDraft] = useState(initialText);
  const committedRef = useRef(false);
  const inputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    if (editing) {
      committedRef.current = false;
      setDraft(initialText);
      queueMicrotask(() => {
        inputRef.current?.focus();
        inputRef.current?.select();
      });
    }
  }, [editing, initialText]);

  if (editing) {
    const commit = () => {
      if (committedRef.current) return;
      committedRef.current = true;
      const trimmed = draft.trim();
      if (trimmed === "") {
        onEnd({ ok: false, reason: "Empty" }, "");
        return;
      }
      onEnd(parseMajorToMinor(trimmed, currency), trimmed);
    };

    return (
      <input
        ref={inputRef}
        type="text"
        inputMode="decimal"
        aria-label={`Amount in ${currency}`}
        value={draft}
        onChange={(ev) => setDraft(ev.target.value)}
        onBlur={commit}
        onKeyDown={(ev) => {
          if (ev.key === "Enter") {
            ev.preventDefault();
            ev.stopPropagation();
            commit();
          } else if (ev.key === "Escape") {
            ev.preventDefault();
            ev.stopPropagation();
            committedRef.current = true;
            onEnd();
          }
        }}
        style={{
          width: "100%",
          minWidth: "72px",
          padding: "1px 4px",
          margin: 0,
          border: 0,
          outline: "none",
          background: "transparent",
          font: "inherit",
          fontVariantNumeric: "tabular-nums",
          color: "inherit",
        }}
      />
    );
  }

  if (blank || value.t !== "num") {
    return (
      <span style={{ color: "var(--faint-foreground)", fontStyle: "italic" }}>
        {placeholder ?? "Empty"}
      </span>
    );
  }

  return (
    <span style={{ fontVariantNumeric: "tabular-nums" }}>
      {formatMinor(value.v, currency)}
    </span>
  );
}
