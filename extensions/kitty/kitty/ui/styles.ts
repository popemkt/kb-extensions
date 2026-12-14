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
  --kitty-hairline: color-mix(in oklab, var(--foreground) 6%, transparent);
  --kitty-border: color-mix(in oklab, var(--foreground) 12%, transparent);
  --kitty-hover: color-mix(in oklab, var(--foreground) 4%, transparent);
  --kitty-chip-bg: color-mix(in oklab, var(--foreground) 5%, transparent);
  --kitty-muted: var(--muted-foreground, oklch(0.5 0 0));
  --kitty-faint: var(--faint-foreground, oklch(0.51 0 0));
  --kitty-pos: color-mix(in oklab, var(--success, #68b457), var(--foreground) 34%);
  --kitty-neg: var(--destructive, #cd171e);
  --kitty-primary: var(--primary, #9e5402);
  --kitty-primary-fg: var(--primary-foreground, #fffbea);
  --kitty-proposal-bg: color-mix(in oklab, var(--primary, #9e5402) 6%, var(--background));
  --kitty-proposal-border: color-mix(in oklab, var(--primary, #9e5402) 32%, transparent);
  --kitty-mono: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
  font-family: var(--font-sans, Inter, system-ui, -apple-system, sans-serif);
  font-size: var(--type-body, 14.5px);
  line-height: 1.6;
  color: var(--foreground);
  background: var(--background);
}

.kitty-root * { box-sizing: border-box; }

.kitty-root button {
  font: inherit;
  color: inherit;
  cursor: pointer;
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

.kitty-btn {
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
}
.kitty-btn:hover { background: var(--kitty-hover); }

.kitty-btn-primary {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 5px;
  font-size: var(--type-meta, 12px);
  font-weight: 500;
  line-height: 1.3;
  border-radius: calc(var(--radius, 8px) - 2px);
  padding: 5px 10px;
  border: 1px solid var(--kitty-primary);
  background: var(--kitty-primary);
  color: var(--kitty-primary-fg);
  white-space: nowrap;
}
.kitty-btn-primary:hover { opacity: 0.92; }
.kitty-btn-primary:disabled, .kitty-btn:disabled { opacity: 0.45; cursor: not-allowed; }

.kitty-icon-btn {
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
}
.kitty-icon-btn:hover { background: var(--kitty-hover); color: var(--foreground); }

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
  grid-template-columns: 70px minmax(0, 1fr) 74px 110px 92px 86px;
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
  gap: 8px;
}

.kitty-doubtful {
  box-shadow: 0 0 0 2px var(--kitty-primary);
}

/* ---- Look A: Pocket-ledger styling at phone width (<= 720px, works down to 360px) ---- */
@media (max-width: 720px) {
  .kitty-desktop-only { display: none !important; }
  .kitty-phone-only { display: flex !important; }

  .kitty-root {
    --kitty-mark: #ffe14a;
    --kitty-wash: color-mix(in oklab, #ffe14a 22%, var(--background));
    --kitty-proposal-bg: var(--kitty-wash);
    --kitty-proposal-border: var(--foreground);
  }

  .kitty-phone-mono {
    font-family: var(--kitty-mono);
    font-variant-numeric: tabular-nums;
  }

  .kitty-hl {
    background: linear-gradient(
      transparent 52%,
      var(--kitty-mark) 52%,
      var(--kitty-mark) 92%,
      transparent 92%
    );
    color: #141412;
    padding: 0 2px;
  }

  .kitty-root button,
  .kitty-btn,
  .kitty-btn-primary,
  .kitty-icon-btn {
    min-height: 44px;
    min-width: 44px;
  }

  .kitty-proposal {
    border-radius: 2px;
    border: 0;
    border-top: 1.5px dashed var(--foreground);
    border-bottom: 1.5px dashed var(--foreground);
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
