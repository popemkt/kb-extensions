import { useEffect, useRef, useState } from "react";
import {
  useNode,
  type ParsedValue,
  type ValueKindSpec,
  type ValueSurfaceProps,
} from "kb-ext-sdk/page";
import {
  currencyDecimals,
  formatMinor,
  fromMinorUnits,
  parseMinorUnitText,
  parseMoneyInput,
} from "../money.ts";
import { KITTY_FIELDS } from "../schema.ts";

/**
 * Currency-neutral spec for `kitty.money`: reads and parses exact integer minor units
 * so any path that bypasses MoneySurface (paste, copy, raw slot text) matches the
 * store's integer minor-unit truth without assuming EUR.
 */
export const MONEY_VALUE_SPEC: ValueKindSpec = {
  editor: "caret",
  text: (value) => (value.t === "num" ? String(value.v) : ""),
  parse: (text) => {
    const parsed = parseMinorUnitText(text);
    return parsed.ok
      ? { ok: true, value: { t: "num", v: parsed.minor } }
      : { ok: false, reason: parsed.reason };
  },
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

function parseFieldMajor(raw: string, currency: string, allowZero: boolean): ParsedValue {
  const res = parseMoneyInput(raw, currency, { allowZero });
  return res.ok
    ? { ok: true, value: { t: "num", v: res.minor } }
    : { ok: false, reason: res.reason };
}

/**
 * Value surface for Kitty's `kitty.money` field type:
 * stores exact integer minor units (`{ t: "num", v: 36000 }`) while displaying
 * formatted currency (`€360.00`) styled identically to kb's built-in `.kb-text` field values.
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

  const allowZero =
    fieldId === KITTY_FIELDS.shareAmount ||
    fieldId === KITTY_FIELDS.exactAmount ||
    fieldId === KITTY_FIELDS.itemAmount;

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

  const textRoleStyle: React.CSSProperties = {
    fontSize: "var(--type-body, 14.5px)",
    lineHeight: "var(--kb-text-leading, 1.6)",
    fontWeight: "var(--kb-text-weight, 400)",
    fontVariantNumeric: "tabular-nums",
  };

  if (editing) {
    const commit = () => {
      if (committedRef.current) return;
      committedRef.current = true;
      const trimmed = draft.trim();
      if (trimmed === "") {
        onEnd({ ok: false, reason: "Empty" }, "");
        return;
      }
      onEnd(parseFieldMajor(trimmed, currency, allowZero), trimmed);
    };

    return (
      <input
        ref={inputRef}
        type="text"
        inputMode="decimal"
        aria-label={`Amount in ${currency}`}
        className="kb-text px-1 tabular-nums text-foreground/70"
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
          ...textRoleStyle,
          width: "100%",
          minWidth: "72px",
          padding: "0 4px",
          margin: 0,
          border: 0,
          outline: "none",
          background: "transparent",
          fontFamily: "inherit",
          color: "inherit",
        }}
      />
    );
  }

  if (blank || value.t !== "num") {
    return (
      <span
        className="kb-text px-1 text-foreground/25 italic"
        style={{ ...textRoleStyle, display: "inline-block" }}
      >
        {placeholder ?? "Empty"}
      </span>
    );
  }

  return (
    <span
      className="kb-text px-1 tabular-nums text-foreground/70"
      style={{ ...textRoleStyle, display: "inline-block" }}
    >
      {formatMinor(value.v, currency)}
    </span>
  );
}
