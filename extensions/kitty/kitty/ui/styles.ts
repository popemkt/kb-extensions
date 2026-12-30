import type { ExpenseCategory } from "../schema.ts";

/** Category tint colors matching kb's tag-chip oklab mixing formula. */
export const CATEGORY_COLORS: Readonly<Record<ExpenseCategory, string>> = {
  Food: "#f97316",
  Transport: "#3b82f6",
  Stay: "#6366f1",
  Groceries: "#22c55e",
  Fun: "#d946ef",
  Other: "#14b8a6",
  Settle: "#06b6d4",
};

export function tagChipStyle(color: string, active = true): React.CSSProperties {
  return {
    display: "inline-flex",
    alignItems: "center",
    height: "21px",
    padding: "0 7px",
    borderRadius: "calc(var(--radius, 8px) - 2px)",
    fontSize: "var(--type-tag, 11.5px)",
    fontWeight: 500,
    whiteSpace: "nowrap",
    background: `color-mix(in oklab, ${color} ${active ? 12 : 5}%, transparent)`,
    color: `color-mix(in oklab, ${color}, var(--foreground) var(--tag-ink-mix, 44%))`,
    opacity: active ? 1 : 0.6,
    border: 0,
  };
}

/**
 * Scoped stylesheet for Kitty:
 * - Main (desktop, >720px): Look B — follows kb's design system tokens (Inter 14.5px/1.6,
 *   amber primary var(--primary), radius var(--radius), hairlines at foreground 6%).
 * - Phone width (<=720px, works down to 360px): Look A pocket-ledger — warm paper/ink contrast,
 *   monospaced tabular figures, debts in brackets, highlighter only on Kitty proposals,
 *   44px touch targets, Chat / Ledger / Balances tabs, and detail as a slide-in sheet.
 */
export const KITTY_STYLESHEET = `
.kitty-root {
  --kitty-hairline: color-mix(in oklab, var(--foreground) 7%, transparent);
  --kitty-border: color-mix(in oklab, var(--foreground) 13%, transparent);
  --kitty-rule: color-mix(in oklab, var(--foreground) 22%, transparent);
  --kitty-hover: color-mix(in oklab, var(--foreground) 4%, transparent);
  --kitty-chip-bg: color-mix(in oklab, var(--foreground) 6%, transparent);
  --kitty-muted: var(--muted-foreground, oklch(0.5 0 0));
  --kitty-faint: var(--faint-foreground, oklch(0.51 0 0));
  --kitty-pos: color-mix(in oklab, var(--success, #68b457), var(--foreground) 28%);
  --kitty-neg: var(--destructive, #cd171e);
  --kitty-primary: var(--primary, #9e5402);
  --kitty-primary-fg: var(--primary-foreground, #fffbea);
  --kitty-pill-on-bg: color-mix(in oklab, var(--primary, #9e5402) 15%, var(--background));
  --kitty-pill-on-border: color-mix(in oklab, var(--primary, #9e5402) 50%, transparent);
  --kitty-pill-on-fg: color-mix(in oklab, var(--primary, #9e5402) 72%, var(--foreground));
  --kitty-proposal-bg: color-mix(in oklab, var(--primary, #9e5402) 6%, var(--background));
  --kitty-proposal-border: color-mix(in oklab, var(--primary, #9e5402) 30%, transparent);
  --kitty-mono: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
  font-family: var(--font-sans, Inter, system-ui, -apple-system, sans-serif);
  font-size: var(--type-body, 14.5px);
  line-height: 1.55;
  color: var(--foreground);
  background: var(--background);
  -webkit-font-smoothing: antialiased;
}

.kitty-root * { box-sizing: border-box; }

.kitty-root button {
  font-family: inherit;
  font-size: inherit;
  line-height: inherit;
  color: inherit;
  cursor: pointer;
}

.kitty-root input,
.kitty-root select {
  font-family: inherit;
  color: inherit;
}

.kitty-root button:focus-visible,
.kitty-root input:focus-visible,
.kitty-root select:focus-visible {
  outline: 2px solid color-mix(in oklab, var(--kitty-primary) 65%, transparent);
  outline-offset: 1px;
}

.kitty-num {
  font-variant-numeric: tabular-nums;
}

.kitty-root .kitty-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 5px;
  font-size: var(--type-meta, 12px);
  font-weight: 500;
  line-height: 1.3;
  border-radius: calc(var(--radius, 8px) - 2px);
  padding: 5px 10px;
  border: 1px solid var(--kitty-border);
  background: var(--background);
  color: var(--foreground);
  white-space: nowrap;
  transition: background 100ms ease, border-color 100ms ease;
}
.kitty-root .kitty-btn:hover {
  background: var(--kitty-hover);
  border-color: var(--kitty-rule);
}

.kitty-root .kitty-btn-primary {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 5px;
  font-size: var(--type-meta, 12px);
  font-weight: 600;
  line-height: 1.3;
  border-radius: calc(var(--radius, 8px) - 2px);
  padding: 5px 11px;
  border: 1px solid var(--kitty-primary);
  background: var(--kitty-primary);
  color: var(--kitty-primary-fg);
  white-space: nowrap;
  transition: opacity 100ms ease, filter 100ms ease;
}
.kitty-root .kitty-btn-primary:hover { filter: brightness(1.05); }
.kitty-root .kitty-btn-primary:disabled,
.kitty-root .kitty-btn:disabled {
  opacity: 0.42;
  cursor: not-allowed;
  filter: none;
}

.kitty-root .kitty-pill {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 4px;
  font-size: var(--type-meta, 12px);
  font-weight: 500;
  line-height: 1.25;
  border-radius: calc(var(--radius, 8px) - 2px);
  padding: 4px 9px;
  border: 1px solid var(--kitty-border);
  background: transparent;
  color: var(--kitty-muted);
  white-space: nowrap;
  transition: background 100ms ease, border-color 100ms ease, color 100ms ease;
}
.kitty-root .kitty-pill:hover {
  background: var(--kitty-hover);
  color: var(--foreground);
}
.kitty-root .kitty-pill[aria-pressed="true"] {
  background: var(--kitty-pill-on-bg);
  border-color: var(--kitty-pill-on-border);
  color: var(--kitty-pill-on-fg);
  font-weight: 600;
}

.kitty-root .kitty-chip-row {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 5px;
}

.kitty-root .kitty-field-btn {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  border: 0;
  background: transparent;
  border-radius: 4px;
  padding: 2px 6px;
  margin-left: -6px;
  text-align: left;
  font-size: var(--type-ui, 13.5px);
  transition: background 100ms ease;
}
.kitty-root .kitty-field-btn:hover {
  background: var(--kitty-hover);
}

.kitty-root .kitty-icon-btn {
  width: 28px;
  height: 28px;
  border-radius: calc(var(--radius, 8px) - 2px);
  border: 0;
  background: transparent;
  color: var(--kitty-muted);
  display: inline-flex;
  align-items: center;
  justify-content: center;
  padding: 0;
  flex: none;
  transition: background 100ms ease, color 100ms ease;
}
.kitty-root .kitty-icon-btn:hover { background: var(--kitty-hover); color: var(--foreground); }

.kitty-root .kitty-link-btn { border: 0; background: transparent; padding: 0; font-size: var(--type-label, 11px); color: var(--kitty-faint); }
.kitty-root .kitty-link-btn:hover,
.kitty-root .kitty-link-btn:focus-visible { text-decoration: underline; color: var(--kitty-muted); }

.kitty-desktop-only {
  display: block;
  flex: 1;
  min-height: 0;
  overflow-y: auto;
  overflow-x: hidden;
  -webkit-overflow-scrolling: touch;
}
.kitty-phone-only { display: none; }

.kitty-root[data-placement="inline"] {
  height: auto !important;
  overflow: visible !important;
}
.kitty-root[data-placement="inline"] .kitty-desktop-only {
  overflow: visible;
}

.kitty-two-col {
  display: grid;
  grid-template-columns: minmax(0, 1fr) minmax(0, 1fr);
  gap: 28px;
}

.kitty-ledger-grid {
  display: grid;
  grid-template-columns: 64px minmax(0, 1fr) 68px 132px 92px 98px;
  align-items: center;
}

.kitty-lrow {
  border-bottom: 1px solid var(--kitty-hairline);
  transition: background 100ms ease;
}
.kitty-lrow:hover { background: var(--kitty-hover); }

.kitty-frow {
  display: flex;
  align-items: center;
  min-height: 32px;
  box-shadow: 0 1px 0 transparent;
}
.kitty-frow:hover { box-shadow: 0 1px 0 var(--kitty-hairline); }

.kitty-proposal {
  border-radius: var(--radius, 8px);
  border: 1px solid var(--kitty-proposal-border);
  background: var(--kitty-proposal-bg);
  padding: 12px;
  display: flex;
  flex-direction: column;
  gap: 9px;
}

.kitty-doubtful {
  box-shadow: 0 0 0 2px var(--kitty-primary);
}

/* ---- Look A: Pocket-ledger styling at phone width (<= 720px, works down to 360px) ---- */
@media (max-width: 720px) {
  .kitty-desktop-only { display: none !important; }
  .kitty-phone-only { display: flex !important; }

  .kitty-root {
    --kitty-mark: #f6d34a;
    --kitty-wash: color-mix(in oklab, var(--kitty-primary) 10%, var(--background));
    --kitty-proposal-bg: var(--kitty-wash);
    --kitty-proposal-border: color-mix(in oklab, var(--kitty-primary) 42%, var(--kitty-border));
  }

  .kitty-phone-mono {
    font-family: var(--kitty-mono);
    font-variant-numeric: tabular-nums;
    letter-spacing: -0.02em;
  }

  .kitty-hl {
    display: inline-block;
    background: var(--kitty-mark);
    color: #141412;
    border-radius: 3px;
    padding: 0 5px;
    line-height: 1.35;
  }

  .kitty-root .kitty-chip-row {
    flex-wrap: nowrap;
    overflow-x: auto;
    scrollbar-width: none;
    padding-bottom: 2px;
    -webkit-overflow-scrolling: touch;
  }
  .kitty-root .kitty-chip-row::-webkit-scrollbar { display: none; }

  .kitty-root .kitty-pill {
    min-height: 30px;
    padding: 4px 10px;
    font-size: 12px;
    flex: none;
  }

  .kitty-root .kitty-btn,
  .kitty-root .kitty-btn-primary {
    min-height: 34px;
    padding: 6px 12px;
    font-size: 12.5px;
  }

  .kitty-root .kitty-icon-btn {
    width: 36px;
    height: 36px;
  }

  .kitty-root .kitty-link-btn { padding: 12px 6px; margin: -12px -6px; }

  /* Above the chat's box, so it covers neither the text nor Send. */
  .kitty-root .kitty-toast-chat { bottom: 144px !important; }

  .kitty-root .kitty-phone-tab {
    min-height: 40px;
    min-width: 44px;
  }

  .kitty-proposal {
    border-radius: 6px;
    border: 1px dashed var(--kitty-proposal-border);
  }

  .kitty-sheet {
    position: fixed;
    inset: 0;
    z-index: 60;
    background: var(--background);
    display: flex;
    flex-direction: column;
    overflow: hidden;
  }
}
`;
