import type { NodeId } from "kb-ext-sdk";
import type { DraftShareSpec, KittyExpense } from "./model.ts";

/** Number of decimal digits (minor units exponent) for common ISO 4217 currencies. */
const CURRENCY_DECIMALS: Readonly<Record<string, number>> = {
  JPY: 0,
  KRW: 0,
  VND: 0,
  CLP: 0,
  ISK: 0,
  HUF: 0,
  KWD: 3,
  BHD: 3,
  OMR: 3,
};

const CURRENCY_SYMBOLS: Readonly<Record<string, string>> = {
  EUR: "€",
  USD: "$",
  GBP: "£",
  JPY: "¥",
  CNY: "¥",
  KRW: "₩",
  VND: "₫",
  CHF: "CHF ",
  CAD: "CA$",
  AUD: "A$",
  SEK: "kr ",
  NOK: "kr ",
  DKK: "kr ",
  PLN: "zł",
  INR: "₹",
  THB: "฿",
  SGD: "S$",
};

export function currencyDecimals(code: string): number {
  return CURRENCY_DECIMALS[code.toUpperCase()] ?? 2;
}

export function currencySymbol(code: string): string {
  const upper = code.toUpperCase();
  return CURRENCY_SYMBOLS[upper] ?? `${upper} `;
}

/** Convert a major-unit decimal amount (e.g. 12.34) into integer minor units (e.g. 1234). */
export function toMinorUnits(major: number, currency: string): number {
  const factor = 10 ** currencyDecimals(currency);
  return Math.round(major * factor);
}

/** Convert integer minor units into major-unit decimal number. */
export function fromMinorUnits(minor: number, currency: string): number {
  const factor = 10 ** currencyDecimals(currency);
  return minor / factor;
}

/**
 * Parse a user-typed major-unit money string into integer minor units for `currency`.
 * - Rejects negative numbers and excess decimal places (never silently rounds).
 * - Accepts comma as decimal separator (e.g. "12,34" -> 1234 for EUR) and handles
 *   mixed thousands/decimal separators ("1,234.56" and "1.234,56").
 */
export function parseMoneyInput(
  raw: string,
  currency: string,
  options?: { readonly allowZero?: boolean },
): { readonly ok: true; readonly minor: number } | { readonly ok: false; readonly reason: string } {
  const decimals = currencyDecimals(currency);
  const trimmed = raw.trim();
  if (!trimmed) return { ok: false, reason: "Enter an amount" };
  const stripped = trimmed
    .replace(/^[A-Za-z€$£¥₹₩₪₫฿₴₦₱\s]+/, "")
    .replace(/[A-Za-z€$£¥₹₩₪₫฿₴₦₱\s]+$/, "");
  if (!stripped) return { ok: false, reason: "Amount must be a number" };
  if (stripped.startsWith("-")) {
    return { ok: false, reason: "Amount cannot be negative" };
  }
  if (!/^\d[\d.,]*$/.test(stripped)) {
    return { ok: false, reason: "Amount must be a valid number" };
  }

  let normalized = stripped;
  const hasDot = stripped.includes(".");
  const hasComma = stripped.includes(",");

  if (hasDot && hasComma) {
    const lastDot = stripped.lastIndexOf(".");
    const lastComma = stripped.lastIndexOf(",");
    if (lastComma > lastDot) {
      normalized = stripped.replace(/\./g, "").replace(",", ".");
    } else {
      normalized = stripped.replace(/,/g, "");
    }
  } else if (hasComma) {
    const parts = stripped.split(",");
    if (parts.length > 2) {
      if (!parts.slice(1).every((p) => p.length === 3)) {
        return { ok: false, reason: "Amount must be a valid number" };
      }
      normalized = parts.join("");
    } else {
      const frac = parts[1] ?? "";
      if (decimals === 0 && frac.length === 3) {
        normalized = `${parts[0]}${frac}`;
      } else {
        normalized = `${parts[0]}.${frac}`;
      }
    }
  } else if (hasDot) {
    const parts = stripped.split(".");
    if (parts.length > 2) {
      if (!parts.slice(1).every((p) => p.length === 3)) {
        return { ok: false, reason: "Amount must be a valid number" };
      }
      normalized = parts.join("");
    }
  }

  const [intPart = "0", fracPart = ""] = normalized.split(".");
  if (fracPart.length > decimals) {
    return {
      ok: false,
      reason:
        decimals === 0
          ? `${currency.toUpperCase()} does not use decimal places`
          : `${currency.toUpperCase()} allows at most ${decimals} decimal places`,
    };
  }
  const paddedFrac = fracPart.padEnd(decimals, "0");
  const minorStr = decimals === 0 ? intPart : `${intPart}${paddedFrac}`;
  const minor = Number(minorStr);
  if (!Number.isSafeInteger(minor) || minor < 0) {
    return { ok: false, reason: "Amount is out of range" };
  }
  if (!options?.allowZero && minor === 0) {
    return { ok: false, reason: "Amount must be greater than zero" };
  }
  return { ok: true, minor };
}

/**
 * Currency/scale-neutral minor-unit parser used by the `kitty.money` ValueKindSpec
 * whenever a value is serialized or pasted outside MoneySurface.
 */
export function parseMinorUnitText(
  text: string,
): { readonly ok: true; readonly minor: number } | { readonly ok: false; readonly reason: string } {
  const trimmed = text.trim();
  if (!/^\d+$/.test(trimmed)) {
    return { ok: false, reason: "Amount must be a non-negative integer in minor units" };
  }
  const v = Number(trimmed);
  if (!Number.isSafeInteger(v) || v < 0) {
    return { ok: false, reason: "Amount is out of range" };
  }
  return { ok: true, minor: v };
}

/**
 * Convert an integer minor-unit amount in `fromCurrency` to integer minor units in `toCurrency`
 * using `rate` (major units of `toCurrency` per 1 major unit of `fromCurrency`).
 */
export function convertMinorUnits(
  origMinor: number,
  fromCurrency: string,
  toCurrency: string,
  rate: number,
): number {
  if (fromCurrency.toUpperCase() === toCurrency.toUpperCase() && rate === 1) {
    return Math.round(origMinor);
  }
  const origMajor = fromMinorUnits(origMinor, fromCurrency);
  return toMinorUnits(origMajor * rate, toCurrency);
}

/** Format integer minor units as currency text (always positive magnitude unless signed/brackets requested). */
export function formatMinor(
  minor: number,
  currency: string,
  options?: { readonly signed?: boolean; readonly brackets?: boolean },
): string {
  const decimals = currencyDecimals(currency);
  const sym = currencySymbol(currency);
  const absMajor = fromMinorUnits(Math.abs(minor), currency);
  const num = absMajor.toFixed(decimals);
  const body = `${sym}${num}`;
  if (minor === 0) return body;
  if (options?.brackets) {
    return minor < 0 ? `(${body})` : body;
  }
  if (options?.signed) {
    return minor > 0 ? `+${body}` : `−${body}`;
  }
  return minor < 0 ? `−${body}` : body;
}

export interface WeightedParticipant {
  readonly memberId: NodeId;
  readonly weight: number;
}

/**
 * Compute exact integer minor-unit shares that sum to `totalMinor`.
 *
 * Rules:
 * - Each participant gets `floor(totalMinor * weight / sumWeights)`.
 * - Remainder cents (`totalMinor - sum(floors)`) go to `payerId` if the payer is
 *   among the participants; otherwise to the first participant in list order.
 * - Throws if `totalMinor` is not a non-negative integer, participants is empty,
 *   or any weight is non-positive.
 */
export function computeWeightedShares(
  totalMinor: number,
  participants: readonly WeightedParticipant[],
  payerId: NodeId,
): DraftShareSpec[] {
  if (!Number.isInteger(totalMinor) || totalMinor < 0) {
    throw new Error(`Amount must be a non-negative integer in minor units (got ${totalMinor})`);
  }
  if (participants.length === 0) {
    throw new Error("At least one participant is required for a split");
  }
  const seen = new Set<NodeId>();
  let totalWeight = 0;
  for (const p of participants) {
    if (seen.has(p.memberId)) {
      throw new Error(`Duplicate participant in split: ${p.memberId}`);
    }
    if (!Number.isFinite(p.weight) || p.weight <= 0) {
      throw new Error(`Share weight must be positive for ${p.memberId}`);
    }
    seen.add(p.memberId);
    totalWeight += p.weight;
  }

  const baseShares = participants.map((p) => {
    const exact = (totalMinor * p.weight) / totalWeight;
    const floored = Math.floor(exact);
    return { memberId: p.memberId, weight: p.weight, amount: floored };
  });

  const assigned = baseShares.reduce((acc, s) => acc + s.amount, 0);
  const remainder = totalMinor - assigned;

  if (remainder !== 0) {
    const payerIdx = baseShares.findIndex((s) => s.memberId === payerId);
    const recipientIdx = payerIdx >= 0 ? payerIdx : 0;
    const target = baseShares[recipientIdx];
    if (target !== undefined) {
      baseShares[recipientIdx] = { ...target, amount: target.amount + remainder };
    }
  }

  return baseShares;
}

/** Convenience helper for equal splits (weight = 1 for every participant). */
export function computeEqualShares(
  totalMinor: number,
  memberIds: readonly NodeId[],
  payerId: NodeId,
): DraftShareSpec[] {
  return computeWeightedShares(
    totalMinor,
    memberIds.map((memberId) => ({ memberId, weight: 1 })),
    payerId,
  );
}

export interface MemberBalance {
  readonly memberId: NodeId;
  /** Total paid out for real spending (excludes transfers and voided expenses). */
  readonly paid: number;
  /** Total share of real spending (excludes transfers and voided expenses). */
  readonly share: number;
  /** Net balance including transfers (positive = owed money, negative = owes money). */
  readonly net: number;
}

/**
 * Compute per-member balances from current expense values.
 * Voided expenses and drafts are ignored. Transfers affect `net` but not `paid`/`share` spending totals.
 */
export function computeBalances(
  memberIds: readonly NodeId[],
  expenses: readonly Pick<KittyExpense, "amount" | "payerId" | "kind" | "status" | "voided" | "shares">[],
): readonly MemberBalance[] {
  const paid = new Map<NodeId, number>();
  const share = new Map<NodeId, number>();
  const net = new Map<NodeId, number>();

  const ensure = (id: NodeId) => {
    if (!paid.has(id)) paid.set(id, 0);
    if (!share.has(id)) share.set(id, 0);
    if (!net.has(id)) net.set(id, 0);
  };

  for (const id of memberIds) ensure(id);

  for (const exp of expenses) {
    if (exp.voided || exp.status !== "confirmed") continue;
    ensure(exp.payerId);
    net.set(exp.payerId, (net.get(exp.payerId) ?? 0) + exp.amount);
    if (exp.kind !== "transfer") {
      paid.set(exp.payerId, (paid.get(exp.payerId) ?? 0) + exp.amount);
    }
    for (const s of exp.shares) {
      ensure(s.memberId);
      net.set(s.memberId, (net.get(s.memberId) ?? 0) - s.amount);
      if (exp.kind !== "transfer") {
        share.set(s.memberId, (share.get(s.memberId) ?? 0) + s.amount);
      }
    }
  }

  return [...net.keys()].map((memberId) => ({
    memberId,
    paid: paid.get(memberId) ?? 0,
    share: share.get(memberId) ?? 0,
    net: net.get(memberId) ?? 0,
  }));
}

export interface SettlementTransfer {
  readonly fromMemberId: NodeId;
  readonly toMemberId: NodeId;
  /** Positive integer minor units. */
  readonly amount: number;
}

/**
 * Compute a minimal-transfer settle-up plan over integer minor-unit net balances.
 *
 * Uses exact subset-sum decomposition for groups up to 14 non-zero members to find
 * the provably fewest transfers (partitioning into maximal zero-sum subsets), and
 * falls back to greedy largest-debtor/largest-creditor matching for larger groups.
 */
export function computeSettleUpPlan(
  balances: readonly Pick<MemberBalance, "memberId" | "net">[],
): readonly SettlementTransfer[] {
  const nonZero = balances.filter((b) => b.net !== 0);
  if (nonZero.length === 0) return [];

  const totalNet = nonZero.reduce((acc, b) => acc + b.net, 0);
  if (totalNet !== 0) {
    throw new RangeError(`Net balances must sum to zero (got ${totalNet})`);
  }

  // Exact zero-sum subset partitioning for small-to-medium groups (<= 14 active members)
  if (nonZero.length <= 14) {
    const subsets = partitionZeroSumSubsets(nonZero);
    const transfers: SettlementTransfer[] = [];
    for (const group of subsets) {
      transfers.push(...greedySettle(group));
    }
    return transfers;
  }

  return greedySettle(nonZero);
}

function greedySettle(
  entries: readonly Pick<MemberBalance, "memberId" | "net">[],
): SettlementTransfer[] {
  const debtors = entries
    .filter((b) => b.net < 0)
    .map((b) => ({ memberId: b.memberId, amount: -b.net }))
    .sort((a, b) => b.amount - a.amount || a.memberId.localeCompare(b.memberId));
  const creditors = entries
    .filter((b) => b.net > 0)
    .map((b) => ({ memberId: b.memberId, amount: b.net }))
    .sort((a, b) => b.amount - a.amount || a.memberId.localeCompare(b.memberId));

  const out: SettlementTransfer[] = [];
  let i = 0;
  let j = 0;
  while (i < debtors.length && j < creditors.length) {
    const debtor = debtors[i]!;
    const creditor = creditors[j]!;
    const transfer = Math.min(debtor.amount, creditor.amount);
    if (transfer > 0) {
      out.push({ fromMemberId: debtor.memberId, toMemberId: creditor.memberId, amount: transfer });
    }
    debtor.amount -= transfer;
    creditor.amount -= transfer;
    if (debtor.amount === 0) i += 1;
    if (creditor.amount === 0) j += 1;
  }
  return out;
}

/**
 * Partition non-zero balances into the maximum number of disjoint non-empty zero-sum subsets.
 * Each zero-sum subset of size k requires at most k - 1 transfers, so maximizing the number
 * of subsets m minimizes total transfers to n - m.
 */
function partitionZeroSumSubsets(
  entries: readonly Pick<MemberBalance, "memberId" | "net">[],
): (readonly Pick<MemberBalance, "memberId" | "net">[])[] {
  const n = entries.length;
  const fullMask = (1 << n) - 1;
  const sums = new Float64Array(1 << n);

  for (let mask = 1; mask <= fullMask; mask++) {
    const lsb = mask & -mask;
    const bit = Math.clz32(lsb) ^ 31;
    sums[mask] = (sums[mask ^ lsb] ?? 0) + (entries[bit]?.net ?? 0);
  }

  if (sums[fullMask] !== 0) {
    throw new RangeError(`Net balances must sum to zero (got ${sums[fullMask]})`);
  }

  const dp = new Int8Array(1 << n);
  const choice = new Int32Array(1 << n);

  for (let mask = 1; mask <= fullMask; mask++) {
    if (sums[mask] !== 0) continue;
    dp[mask] = 1;
    choice[mask] = mask;
    for (let sub = (mask - 1) & mask; sub > 0; sub = (sub - 1) & mask) {
      if (sums[sub] === 0 && (dp[sub] ?? 0) > 0 && (dp[mask ^ sub] ?? 0) > 0) {
        const candidate = (dp[sub] ?? 0) + (dp[mask ^ sub] ?? 0);
        if (candidate > (dp[mask] ?? 0)) {
          dp[mask] = candidate;
          choice[mask] = sub;
        }
      }
    }
  }

  const parts: (readonly Pick<MemberBalance, "memberId" | "net">[])[] = [];
  const collect = (mask: number) => {
    const sub = choice[mask] ?? mask;
    if (sub === mask) {
      const group: Pick<MemberBalance, "memberId" | "net">[] = [];
      for (let i = 0; i < n; i++) {
        if ((mask & (1 << i)) !== 0) {
          const item = entries[i];
          if (item !== undefined) group.push(item);
        }
      }
      parts.push(group);
    } else {
      collect(sub);
      collect(mask ^ sub);
    }
  };
  collect(fullMask);
  return parts;
}
