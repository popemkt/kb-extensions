import type { NodeId } from "kb-ext-sdk";
import { currencyDecimals, currencySymbol, fromMinorUnits, toMinorUnits } from "./money.ts";
import type { ExpenseCategory, ExpenseVia, KittyExpense, KittyMember } from "./model.ts";

export type LedgerFilterChip =
  | { readonly kind: "payer"; readonly memberId: NodeId }
  | { readonly kind: "person"; readonly memberId: NodeId }
  | { readonly kind: "category"; readonly category: ExpenseCategory }
  | { readonly kind: "minAmount"; readonly minor: number }
  | { readonly kind: "maxAmount"; readonly minor: number }
  | { readonly kind: "source"; readonly via: ExpenseVia }
  | { readonly kind: "date"; readonly mode: "today" | "yesterday" | "this-week" | "exact"; readonly iso?: string }
  | { readonly kind: "edited"; readonly value: true }
  | { readonly kind: "voided"; readonly value: true }
  | { readonly kind: "text"; readonly query: string };

export type LedgerSortKey = "date" | "amount" | "payer" | "category" | "description";
export type LedgerSortDir = 1 | -1;

export interface SearchParseContext {
  readonly members: readonly KittyMember[];
  readonly callerMemberId: NodeId | null;
  readonly baseCurrency: string;
  readonly today: string; // YYYY-MM-DD
}

function escapeRegExp(s: string): string {
  return s.replaceAll(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function addDaysIso(isoDate: string, deltaDays: number): string {
  const parts = isoDate.slice(0, 10).split("-").map(Number);
  const y = parts[0] ?? 2026;
  const m = (parts[1] ?? 1) - 1;
  const d = parts[2] ?? 1;
  const dt = new Date(Date.UTC(y, m, d + deltaDays));
  return dt.toISOString().slice(0, 10);
}

const SELF_SEARCH_RE = /\b(?:involves me|involving me|with me|my share|mine|i'm in|i was in|i paid|paid by me)\b/i;

export function mentionsUnresolvedSelf(query: string, callerMemberId: NodeId | null): boolean {
  return callerMemberId === null && SELF_SEARCH_RE.test(query.replaceAll(/[’‘]/g, "'"));
}

/**
 * Parse a natural-language search sentence (e.g. "food over 20 Ana paid this week")
 * into structured, removable filter chips. Leftover words become a `text` chip.
 */
export function parseSearchQuery(query: string, ctx: SearchParseContext): LedgerFilterChip[] {
  let low = ` ${query.toLowerCase().replaceAll(/[’‘]/g, "'")} `;
  const out: LedgerFilterChip[] = [];

  const selfId = ctx.callerMemberId;
  const aliases = new Map<string, NodeId>();
  if (selfId !== null) {
    aliases.set("me", selfId);
    aliases.set("you", selfId);
    aliases.set("i", selfId);
  }
  for (const m of ctx.members) {
    const full = m.name.trim().toLowerCase();
    if (full.length > 0) {
      aliases.set(full, m.id);
      const first = full.split(/\s+/)[0];
      if (first !== undefined && first.length > 0 && !aliases.has(first)) {
        aliases.set(first, m.id);
      }
    }
  }

  const take = (re: RegExp, fn: (...args: string[]) => void) => {
    low = low.replace(re, (...args: unknown[]) => {
      const strs = args.filter((a): a is string => typeof a === "string");
      fn(...strs);
      return " ";
    });
  };

  const toMinor = (raw: string) => toMinorUnits(Number.parseFloat(raw.replace(",", ".")), ctx.baseCurrency);

  // Amount ranges
  take(
    /\bbetween\s*[€$£¥]?\s*(\d+(?:[.,]\d+)?)\s*(?:and|-|to)\s*[€$£¥]?\s*(\d+(?:[.,]\d+)?)\s*(?:€|\$|£|eur|euros?|usd|gbp)?/gi,
    (_m, a, b) => {
      if (a) out.push({ kind: "minAmount", minor: toMinor(a) });
      if (b) out.push({ kind: "maxAmount", minor: toMinor(b) });
    },
  );
  take(
    /(?:\bover|\babove|\bmore than|>=?)\s*[€$£¥]?\s*(\d+(?:[.,]\d+)?)\s*(?:€|\$|£|eur|euros?|usd|gbp)?/gi,
    (_m, a) => {
      if (a) out.push({ kind: "minAmount", minor: toMinor(a) });
    },
  );
  take(
    /(?:\bunder|\bbelow|\bless than|<=?)\s*[€$£¥]?\s*(\d+(?:[.,]\d+)?)\s*(?:€|\$|£|eur|euros?|usd|gbp)?/gi,
    (_m, a) => {
      if (a) out.push({ kind: "maxAmount", minor: toMinor(a) });
    },
  );

  // People & payer
  const allNames = [...aliases.keys()].sort((a, b) => b.length - a.length);
  const nonSelfNames = allNames.filter((k) => k !== "me" && k !== "you" && k !== "i");

  if (allNames.length > 0) {
    const P = `(${allNames.map(escapeRegExp).join("|")})`;
    take(new RegExp(`\\b${P}\\s+paid\\b`, "gi"), (_m, who) => {
      const id = who ? aliases.get(who.toLowerCase()) : undefined;
      if (id !== undefined) out.push({ kind: "payer", memberId: id });
    });
    take(new RegExp(`\\bpaid\\s+by\\s+${P}\\b`, "gi"), (_m, who) => {
      const id = who ? aliases.get(who.toLowerCase()) : undefined;
      if (id !== undefined) out.push({ kind: "payer", memberId: id });
    });
  }

  take(/\b(?:involves me|involving me|with me|my share|mine|i'm in|i was in)\b/gi, () => {
    if (selfId !== null) out.push({ kind: "person", memberId: selfId });
  });
  if (selfId === null) {
    take(/\b(?:i paid|paid by me)\b/gi, () => {});
  }

  if (nonSelfNames.length > 0) {
    const N = `(${nonSelfNames.map(escapeRegExp).join("|")})`;
    take(new RegExp(`\\b(?:involves|involving|with|incl\\w*)\\s+${N}\\b`, "gi"), (_m, who) => {
      const id = who ? aliases.get(who.toLowerCase()) : undefined;
      if (id !== undefined) out.push({ kind: "person", memberId: id });
    });
    take(new RegExp(`\\b${N}\\b`, "gi"), (_m, who) => {
      const id = who ? aliases.get(who.toLowerCase()) : undefined;
      if (id !== undefined) out.push({ kind: "person", memberId: id });
    });
  }

  // Categories
  const catMap: Readonly<Record<string, ExpenseCategory>> = {
    food: "Food",
    meals: "Food",
    drinks: "Food",
    transport: "Transport",
    transit: "Transport",
    travel: "Transport",
    stay: "Stay",
    lodging: "Stay",
    groceries: "Groceries",
    fun: "Fun",
    other: "Other",
  };
  take(
    /\b(food|meals|drinks|transport|transit|travel|stay|lodging|groceries|fun|other)\b/gi,
    (_m, word) => {
      const cat = word ? catMap[word.toLowerCase()] : undefined;
      if (cat !== undefined) out.push({ kind: "category", category: cat });
    },
  );

  // Source (via)
  take(/\b(settle-ups?|settle ups?|settlements?|transfers?|payments?)\b/gi, () => {
    out.push({ kind: "source", via: "settle-up" });
  });
  take(/\b(receipts?|scanned|scans?|photos?)\b/gi, () => {
    out.push({ kind: "source", via: "scan" });
  });
  take(/\b(voice|spoken|said)\b/gi, () => {
    out.push({ kind: "source", via: "voice" });
  });
  take(/\b(typed|chat)\b/gi, () => {
    out.push({ kind: "source", via: "chat" });
  });

  // Status flags
  take(/\b(voided|deleted|void)\b/gi, () => {
    out.push({ kind: "voided", value: true });
  });
  take(/\b(edited|changed|corrected)\b/gi, () => {
    out.push({ kind: "edited", value: true });
  });

  // Dates
  take(/\bthis week\b|\blast 7 days\b|\bpast week\b/gi, () => {
    out.push({ kind: "date", mode: "this-week" });
  });
  take(/\btoday\b/gi, () => {
    out.push({ kind: "date", mode: "today", iso: ctx.today.slice(0, 10) });
  });
  take(/\byesterday\b/gi, () => {
    out.push({ kind: "date", mode: "yesterday", iso: addDaysIso(ctx.today, -1) });
  });
  take(/\b(\d{4}-\d{2}-\d{2})\b/g, (_m, iso) => {
    if (iso) out.push({ kind: "date", mode: "exact", iso });
  });

  // Leftover text
  const stopWords =
    /\b(show|me|all|the|a|an|and|or|on|in|at|of|for|by|expenses?|spent|spending|things?|stuff|what|which|was|were|paid|that|is|are|from|than|euros?|eur|usd|gbp|€|\$|£)\b/gi;
  const leftover = low
    .replace(stopWords, " ")
    .replace(/[^\p{L}\p{N}' -]/gu, " ")
    .replace(/\s+/g, " ")
    .trim();
  if (leftover.length > 0) {
    out.push({ kind: "text", query: leftover });
  }

  return out;
}

export function mergeFilterChips(
  existing: readonly LedgerFilterChip[],
  incoming: readonly LedgerFilterChip[],
): LedgerFilterChip[] {
  const singletonKinds = new Set(["payer", "minAmount", "maxAmount", "date", "source", "category"]);
  let next = [...existing];
  for (const chip of incoming) {
    if (singletonKinds.has(chip.kind)) {
      next = next.filter((c) => c.kind !== chip.kind);
    } else {
      const sig = JSON.stringify(chip);
      next = next.filter((c) => JSON.stringify(c) !== sig);
    }
    next.push(chip);
  }
  return next;
}

export function filterChipLabel(
  chip: LedgerFilterChip,
  members: readonly KittyMember[],
  callerMemberId: NodeId | null,
  baseCurrency: string,
): string {
  const nameOf = (id: NodeId) => members.find((m) => m.id === id)?.name ?? id;
  const sym = currencySymbol(baseCurrency);
  switch (chip.kind) {
    case "payer":
      return `Paid by ${chip.memberId === callerMemberId ? "You" : nameOf(chip.memberId)}`;
    case "person":
      return chip.memberId === callerMemberId ? "Involves me" : `Involves ${nameOf(chip.memberId)}`;
    case "category":
      return `Category #${chip.category.toLowerCase()}`;
    case "minAmount": {
      const dec = currencyDecimals(baseCurrency);
      const divisor = 10 ** dec;
      const major = fromMinorUnits(chip.minor, baseCurrency);
      return `Over ${sym}${major.toFixed(chip.minor % divisor === 0 ? 0 : dec)}`;
    }
    case "maxAmount": {
      const dec = currencyDecimals(baseCurrency);
      const divisor = 10 ** dec;
      const major = fromMinorUnits(chip.minor, baseCurrency);
      return `Under ${sym}${major.toFixed(chip.minor % divisor === 0 ? 0 : dec)}`;
    }
    case "source": {
      const labels: Record<ExpenseVia, string> = {
        scan: "receipt scan",
        voice: "voice",
        chat: "chat",
        "settle-up": "settle-up",
      };
      return `Source: ${labels[chip.via]}`;
    }
    case "date":
      if (chip.mode === "today") return "Today";
      if (chip.mode === "yesterday") return "Yesterday";
      if (chip.mode === "this-week") return "This week";
      return chip.iso ?? "Date";
    case "edited":
      return "Edited";
    case "voided":
      return "Voided";
    case "text":
      return `Text “${chip.query}”`;
  }
}

export function expenseMatchesChip(
  expense: KittyExpense,
  chip: LedgerFilterChip,
  members: readonly KittyMember[],
  today: string,
): boolean {
  switch (chip.kind) {
    case "payer":
      return expense.payerId === chip.memberId;
    case "person":
      return (
        expense.payerId === chip.memberId ||
        expense.shares.some((s) => s.memberId === chip.memberId && s.amount > 0)
      );
    case "category":
      return expense.category === chip.category;
    case "minAmount":
      return expense.amount >= chip.minor;
    case "maxAmount":
      return expense.amount <= chip.minor;
    case "source":
      return expense.via === chip.via;
    case "date": {
      const expDay = expense.date.slice(0, 10);
      if (chip.mode === "today") return expDay === (chip.iso ?? today.slice(0, 10));
      if (chip.mode === "yesterday") return expDay === (chip.iso ?? addDaysIso(today, -1));
      if (chip.mode === "this-week") {
        const start = addDaysIso(today, -6);
        const end = today.slice(0, 10);
        return expDay >= start && expDay <= end;
      }
      return expDay === chip.iso;
    }
    case "edited":
      return expense.edits.length > 0;
    case "voided":
      return expense.voided;
    case "text": {
      const q = chip.query.toLowerCase();
      const payerName = members.find((m) => m.id === expense.payerId)?.name.toLowerCase() ?? "";
      return (
        expense.description.toLowerCase().includes(q) ||
        payerName.includes(q) ||
        expense.category.toLowerCase().includes(q)
      );
    }
  }
}

export function filterAndSortExpenses(
  expenses: readonly KittyExpense[],
  chips: readonly LedgerFilterChip[],
  sort: { readonly key: LedgerSortKey; readonly dir: LedgerSortDir },
  members: readonly KittyMember[],
  today: string,
): KittyExpense[] {
  const filtered = expenses.filter((e) =>
    chips.every((chip) => expenseMatchesChip(e, chip, members, today)),
  );
  const nameOf = (id: NodeId) => members.find((m) => m.id === id)?.name.toLowerCase() ?? id;
  return filtered.sort((a, b) => {
    let cmp = 0;
    if (sort.key === "date") cmp = a.date.localeCompare(b.date) || a.id.localeCompare(b.id);
    else if (sort.key === "amount") cmp = a.amount - b.amount;
    else if (sort.key === "payer") cmp = nameOf(a.payerId).localeCompare(nameOf(b.payerId));
    else if (sort.key === "category") cmp = a.category.localeCompare(b.category);
    else cmp = a.description.toLowerCase().localeCompare(b.description.toLowerCase());
    return cmp * sort.dir;
  });
}

export interface DayGroup {
  readonly day: string;
  readonly expenses: readonly KittyExpense[];
  readonly spendingTotal: number;
}

export function groupExpensesByDay(expenses: readonly KittyExpense[]): DayGroup[] {
  const order: string[] = [];
  const map = new Map<string, KittyExpense[]>();
  for (const exp of expenses) {
    const day = exp.date.slice(0, 10) || "Undated";
    let list = map.get(day);
    if (list === undefined) {
      list = [];
      map.set(day, list);
      order.push(day);
    }
    list.push(exp);
  }
  return order.map((day) => {
    const list = map.get(day) ?? [];
    const spendingTotal = list
      .filter((e) => !e.voided && e.kind !== "transfer")
      .reduce((acc, e) => acc + e.amount, 0);
    return { day, expenses: list, spendingTotal };
  });
}

export interface LedgerSummary {
  readonly count: number;
  readonly voidedCount: number;
  readonly transferCount: number;
  readonly totalSpending: number;
  readonly yourShare: number;
}

export function summarizeExpenses(
  expenses: readonly KittyExpense[],
  callerMemberId: NodeId | null,
): LedgerSummary {
  let voidedCount = 0;
  let transferCount = 0;
  let totalSpending = 0;
  let yourShare = 0;

  for (const e of expenses) {
    if (e.voided) {
      voidedCount += 1;
      continue;
    }
    if (e.kind === "transfer") {
      transferCount += 1;
      continue;
    }
    totalSpending += e.amount;
    if (callerMemberId !== null) {
      const share = e.shares.find((s) => s.memberId === callerMemberId);
      if (share !== undefined) yourShare += share.amount;
    }
  }

  return {
    count: expenses.length,
    voidedCount,
    transferCount,
    totalSpending,
    yourShare,
  };
}
