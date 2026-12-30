import type { NodeId } from "kb-ext-sdk";
import {
  computeEqualShares,
  computeWeightedShares,
  convertMinorUnits,
  toMinorUnits,
} from "./money.ts";
import {
  KITTY_CATEGORIES,
  type EditProposal,
  type ExpenseCategory,
  type ExpenseDraft,
  type ExpenseVia,
  type KittyEditChange,
  type KittyExpense,
  type KittyMember,
  type SplitMode,
} from "./model.ts";

export interface ParseExpenseContext {
  readonly groupId: NodeId;
  readonly members: readonly KittyMember[];
  readonly baseCurrency: string;
  readonly callerMemberId: NodeId | null;
  readonly today: string;
  /** Remembered FX rates for the group, keyed by "ORIG->BASE" (e.g. "USD->EUR"). */
  readonly rememberedRates?: Readonly<Record<string, { readonly rate: number; readonly date: string }>>;
  readonly via?: ExpenseVia;
  readonly receiptAsset?: string | null;
}

export interface RulesParseResult {
  readonly draft: ExpenseDraft | null;
  readonly confident: boolean;
  readonly question: string | null;
  readonly doubtfulFields: readonly string[];
}

const CURRENCY_PATTERNS: readonly { readonly code: string; readonly re: RegExp }[] = [
  { code: "USD", re: /\$|\busd\b|\bdollars?\b/i },
  { code: "GBP", re: /£|\bgbp\b|\bpounds?\b/i },
  { code: "EUR", re: /€|\beur\b|\beuros?\b/i },
  { code: "JPY", re: /¥|\bjpy\b|\byen\b/i },
  { code: "CHF", re: /\bchf\b|\bfrancs?\b/i },
  { code: "CAD", re: /\bcad\b|\bca\$/i },
  { code: "AUD", re: /\baud\b|\ba\$/i },
  { code: "VND", re: /₫|\bvnd\b/i },
  { code: "KRW", re: /₩|\bkrw\b/i },
  { code: "THB", re: /฿|\bthb\b|\bbaht\b/i },
  { code: "INR", re: /₹|\binr\b|\brupees?\b/i },
  { code: "SGD", re: /\bsgd\b|\bs\$/i },
];

export function detectCategory(text: string): ExpenseCategory {
  const low = text.toLowerCase();
  if (
    /\b(dinner|lunch|breakfast|brunch|food|restaurant|cafe|coffee|pastel|pastéis|pasteis|beer|wine|drinks?|bar|sardines?|tapas|gelato|ice cream|pizza|burger|sushi|ramen|bakery|tostas?|snack|meal|cocktail|pub)\b/.test(
      low,
    )
  ) {
    return "Food";
  }
  if (
    /\b(taxi|uber|bolt|lyft|train|tram|bus|metro|subway|fuel|petrol|gas|parking|flight|ferry|cab|toll|airport|transit)\b/.test(
      low,
    )
  ) {
    return "Transport";
  }
  if (/\b(airbnb|hotel|hostel|room|stay|lodging|villa|apartment|booking|rent|resort)\b/.test(low)) {
    return "Stay";
  }
  if (/\b(grocer\w*|supermarket|pingo|market|lidl|aldi|tesco|trader|carrefour|mart)\b/.test(low)) {
    return "Groceries";
  }
  if (/\b(ticket|tickets|museum|tour|club|show|surf|fado|concert|palace|cinema|movie|bowling|park|zoo)\b/.test(low)) {
    return "Fun";
  }
  return "Other";
}

function escapeRegExp(s: string): string {
  return s.replaceAll(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function memberAliases(
  members: readonly KittyMember[],
  callerMemberId: NodeId | null,
): Map<string, NodeId> {
  const map = new Map<string, NodeId>();
  if (callerMemberId !== null) {
    map.set("me", callerMemberId);
    map.set("i", callerMemberId);
    map.set("my", callerMemberId);
    map.set("myself", callerMemberId);
    map.set("you", callerMemberId);
  }
  for (const m of members) {
    const full = m.name.trim().toLowerCase();
    if (full.length > 0) {
      map.set(full, m.id);
      const first = full.split(/\s+/)[0];
      if (first !== undefined && first.length > 0 && !map.has(first)) {
        map.set(first, m.id);
      }
    }
  }
  return map;
}

function extractAmountAndCurrency(
  rawText: string,
  baseCurrency: string,
): { readonly major: number; readonly token: string; readonly currency: string; readonly explicitCurrency: boolean } | null {
  // Prefer amounts adjacent to currency symbols/codes before bare numbers,
  // avoiding ratio numbers like "2:1" or "60/40".
  const strippedRatios = rawText.replace(/\b\d+(?:\s*[:/]\s*\d+)+\b/g, " ");
  let currency = baseCurrency.toUpperCase();
  let explicitCurrency = false;
  for (const { code, re } of CURRENCY_PATTERNS) {
    if (re.test(strippedRatios)) {
      currency = code;
      explicitCurrency = true;
      break;
    }
  }

  // Look for symbol-prefixed or code-suffixed number first
  const curNum =
    strippedRatios.match(/(?:€|\$|£|¥|₫|₩|฿|₹)\s*(\d+(?:[.,]\d{1,2})?)/) ??
    strippedRatios.match(/(\d+(?:[.,]\d{1,2})?)\s*(?:€|\$|£|¥|eur|euros?|usd|dollars?|gbp|pounds?|jpy|yen|chf|cad|aud|vnd|krw|thb|inr|sgd)\b/i) ??
    strippedRatios.match(/\b(\d+(?:[.,]\d{1,2})?)\b/);

  if (!curNum || curNum[1] === undefined) return null;
  const major = Number.parseFloat(curNum[1].replace(",", "."));
  if (!Number.isFinite(major) || major <= 0) return null;
  return { major, token: curNum[1], currency, explicitCurrency };
}

function findMentionedMembers(
  fragment: string,
  aliases: ReadonlyMap<string, NodeId>,
  includeSelfWords: boolean,
): NodeId[] {
  const keys = [...aliases.keys()]
    .filter((k) => includeSelfWords || (k !== "i" && k !== "my" && k !== "myself"))
    .sort((a, b) => b.length - a.length);
  if (keys.length === 0) return [];
  const re = new RegExp(`\\b(${keys.map(escapeRegExp).join("|")})\\b`, "gi");
  const found: NodeId[] = [];
  for (const match of fragment.matchAll(re)) {
    const word = match[1]?.toLowerCase();
    if (word === undefined) continue;
    const id = aliases.get(word);
    if (id !== undefined && !found.includes(id)) {
      found.push(id);
    }
  }
  return found;
}

export function matchExplicitPayer(
  low: string,
  members: readonly KittyMember[],
  callerMemberId: NodeId | null = null,
): { readonly payerId: NodeId; readonly matched: string } | null {
  const aliases = memberAliases(members, callerMemberId);
  const keys = [...aliases.keys()].filter((k) => k !== "my" && k !== "myself").sort((a, b) => b.length - a.length);
  if (keys.length === 0) return null;
  const pat = keys.map(escapeRegExp).join("|");
  const norm = low.toLowerCase().replaceAll(/[’‘]/g, "'");
  const pm = norm.match(new RegExp(`\\b(${pat})\\s+(?:paid|got|covered|bought|fronted|paying)\\b`, "i")) ?? norm.match(new RegExp(`\\bpaid\\s+by\\s+(${pat})\\b`, "i"));
  const payerId = pm?.[1] ? aliases.get(pm[1].toLowerCase()) : undefined;
  return payerId !== undefined && pm ? { payerId, matched: pm[0] } : null;
}

/**
 * Rules-first local expense parser.
 * Parses amounts, currency signs/codes, payer, participants, "except"/"for"/"with",
 * ratio splits ("2:1 Ana/Bo", "60/40 Ana/Bo"), categories, and descriptions in < 100ms.
 */
export function parseExpenseRules(rawText: string, ctx: ParseExpenseContext): RulesParseResult {
  const text = rawText.trim();
  const allMemberIds = ctx.members.map((m) => m.id);
  if (allMemberIds.length === 0) return { draft: null, confident: false, question: "Add at least one member to this group before logging expenses.", doubtfulFields: ["members"] };
  const parsedAmount = extractAmountAndCurrency(text, ctx.baseCurrency);
  if (parsedAmount === null) return { draft: null, confident: false, question: "How much was it?", doubtfulFields: ["amount"] };

  const aliases = memberAliases(ctx.members, ctx.callerMemberId);
  const nonSelfKeys = [...aliases.keys()].filter((k) => k !== "my" && k !== "myself").sort((a, b) => b.length - a.length);
  const namePattern = nonSelfKeys.map(escapeRegExp).join("|");
  const low = text.toLowerCase().replaceAll(/[’‘]/g, "'");
  const explicitPayer = matchExplicitPayer(low, ctx.members, ctx.callerMemberId);
  const payerId = explicitPayer?.payerId ?? ctx.callerMemberId;
  const payerExplicit = explicitPayer !== null;
  let rest = explicitPayer !== null ? low.replace(explicitPayer.matched, " ") : low;
  if (payerId === null) return { draft: null, confident: false, question: null, doubtfulFields: ["payer"] };

  // Check for explicit weighted split like "2:1 Ana/Bo" or "60/40 Ana and Bo"
  let splitMode: SplitMode = "equal";
  let weightedParticipants: { readonly memberId: NodeId; readonly weight: number }[] | null = null;

  if (namePattern.length > 0) {
    const ratioRe = new RegExp(
      `\\b(\\d+(?:\\.\\d+)?)\\s*[:/]\\s*(\\d+(?:\\.\\d+)?)(?:\\s*[:/]\\s*(\\d+(?:\\.\\d+)?))?\\s+(?:between\\s+)?(${namePattern})\\s*(?:/|and|,|&)\\s*(${namePattern})(?:\\s*(?:/|and|,|&)\\s*(${namePattern}))?\\b`,
      "i",
    );
    const rm = rest.match(ratioRe);
    if (rm && rm[1] && rm[2] && rm[4] && rm[5]) {
      const w1 = Number.parseFloat(rm[1]);
      const w2 = Number.parseFloat(rm[2]);
      const m1 = aliases.get(rm[4].toLowerCase());
      const m2 = aliases.get(rm[5].toLowerCase());
      if (m1 && m2 && m1 !== m2 && w1 > 0 && w2 > 0) {
        const list: { memberId: NodeId; weight: number }[] = [
          { memberId: m1, weight: w1 },
          { memberId: m2, weight: w2 },
        ];
        if (rm[3] && rm[6]) {
          const w3 = Number.parseFloat(rm[3]);
          const m3 = aliases.get(rm[6].toLowerCase());
          if (m3 && m3 !== m1 && m3 !== m2 && w3 > 0) {
            list.push({ memberId: m3, weight: w3 });
          }
        }
        weightedParticipants = list;
        splitMode = list.every((item) => item.weight === list[0]?.weight) ? "equal" : "shares";
        rest = rest.replace(rm[0], " ");
      }
    }
  }

  let participants: NodeId[] = allMemberIds;
  let splitExplicit = weightedParticipants !== null;

  if (weightedParticipants === null) {
    const exceptMatch = rest.match(/\b(?:except|but\s+not|without|excluding|minus)\b(.*)$/i);
    if (exceptMatch && exceptMatch[1] !== undefined) {
      const excluded = findMentionedMembers(exceptMatch[1], aliases, true);
      if (excluded.length > 0) {
        participants = allMemberIds.filter((id) => !excluded.includes(id));
        splitExplicit = true;
      }
    } else {
      const forMatch = rest.match(/\b(?:for|split\s+between|between|split\s+with|with)\b(.*)$/i);
      const searchZone = forMatch?.[1] ?? rest;
      const mentioned = findMentionedMembers(searchZone, aliases, false);
      if (mentioned.length > 0) {
        participants = mentioned.slice();
        if (/\bwith\b/i.test(rest) && !participants.includes(payerId)) {
          participants.unshift(payerId);
        }
        splitExplicit = true;
      } else if (/\b(everyone|all\s+of\s+us|all|equally|evenly)\b/i.test(rest)) {
        participants = allMemberIds;
        splitExplicit = true;
      }
    }
  }

  if (participants.length === 0) {
    participants = [payerId];
  }

  // Keep group member ordering for neat display
  if (weightedParticipants === null) {
    participants = allMemberIds.filter((id) => participants.includes(id));
  }

  // FX rate lookup
  const baseCur = ctx.baseCurrency.toUpperCase();
  const origCur = parsedAmount.currency.toUpperCase();
  const pairKey = `${origCur}->${baseCur}`;
  const remembered = ctx.rememberedRates?.[pairKey];
  const isForeign = origCur !== baseCur;
  const fxRate = isForeign ? (remembered?.rate ?? 1) : 1;
  const fxDate = isForeign ? (remembered?.date ?? ctx.today) : ctx.today;
  const fxSource = !isForeign ? "same-currency" : remembered !== undefined ? "group-last" : "manual";
  const origAmount = toMinorUnits(parsedAmount.major, origCur);
  const amount = isForeign ? convertMinorUnits(origAmount, origCur, baseCur, fxRate) : origAmount;

  const shares =
    weightedParticipants !== null
      ? computeWeightedShares(amount, weightedParticipants, payerId)
      : computeEqualShares(amount, participants, payerId);

  // Clean description
  const memberNameStrip =
    nonSelfKeys.length > 0 ? new RegExp(`\\b(?:${nonSelfKeys.map(escapeRegExp).join("|")})\\b`, "gi") : null;
  let desc = text
    .replace(/[€$£¥₫₩฿₹]/g, " ")
    .replace(parsedAmount.token, " ")
    .replace(/\b\d+(?:\.\d+)?\s*[:/]\s*\d+(?:\.\d+)?(?:\s*[:/]\s*\d+(?:\.\d+)?)?\b/g, " ");
  if (memberNameStrip !== null) {
    desc = desc.replace(memberNameStrip, " ");
  }
  desc = desc
    .replace(
      /\b(me|i|my|myself|you|paid|pays|pay|paying|by|for|with|the|and|split|between|except|but\s+not|without|excluding|minus|everyone|all|of|us|eur|euros?|usd|dollars?|gbp|pounds?|jpy|yen|chf|cad|aud|got|covered|bought|fronted|equally|evenly|on|a|an|just)\b/gi,
      " ",
    )
    .replace(/[,.;:]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  const hasRealDesc = desc.length > 0;
  desc = hasRealDesc ? desc.charAt(0).toUpperCase() + desc.slice(1) : "Expense";

  const doubtfulFields: string[] = [];
  if (isForeign && remembered === undefined) doubtfulFields.push("fxRate");
  if (!hasRealDesc) doubtfulFields.push("description");
  if (!splitExplicit && ctx.members.length > 1 && /\b(split|some|half|part|shared)\b/i.test(low)) {
    doubtfulFields.push("shares");
  }

  const via: ExpenseVia = ctx.via ?? (ctx.receiptAsset ? "scan" : "chat");
  const sourceLabel = via === "scan" ? "scanned" : via === "voice" ? "spoken" : "typed";

  const draft: ExpenseDraft = {
    groupId: ctx.groupId,
    description: desc,
    date: ctx.today,
    origAmount,
    origCurrency: origCur,
    fxRate,
    fxDate,
    fxSource,
    amount,
    baseCurrency: baseCur,
    payerId,
    category: detectCategory(text),
    via,
    sourceLabel,
    splitMode,
    shares,
    receiptAsset: ctx.receiptAsset ?? null,
    items: [],
    doubtfulFields,
  };

  // Confidence heuristics:
  // Rules are confident on clear typed expenses; ask one question only when truly vague
  // (e.g., no description at all and no explicit split/payer, or ambiguous "shared/some").
  const vague =
    (!hasRealDesc && !payerExplicit && !splitExplicit) ||
    doubtfulFields.includes("shares");

  const question = !vague
    ? null
    : doubtfulFields.includes("shares")
      ? "Who was in on this split?"
      : "What was this expense for, and who was in?";

  return {
    draft,
    confident: !vague,
    question,
    doubtfulFields,
  };
}

/**
 * Re-parse a partial draft with a single clarifying answer.
 * Always produces a best-guess draft (never asks a second question).
 */
export function applyClarificationToDraft(
  previous: ExpenseDraft,
  answer: string,
  ctx: ParseExpenseContext,
): ExpenseDraft {
  const aliases = memberAliases(ctx.members, ctx.callerMemberId);
  const allMemberIds = ctx.members.map((m) => m.id);
  const low = answer.toLowerCase().replaceAll(/[’‘]/g, "'");

  let description = previous.description;
  let payerId = previous.payerId;
  let splitMode = previous.splitMode;
  let participants = previous.shares.map((s) => s.memberId);
  let weighted: { memberId: NodeId; weight: number }[] | null = null;
  let category = previous.category;

  // Check if answer mentions members / everyone / except
  const exceptMatch = low.match(/\b(?:except|but\s+not|without|excluding)\b(.*)$/i);
  if (exceptMatch && exceptMatch[1] !== undefined) {
    const excluded = findMentionedMembers(exceptMatch[1], aliases, true);
    if (excluded.length > 0) {
      participants = allMemberIds.filter((id) => !excluded.includes(id));
    }
  } else if (/\b(everyone|all|all of us)\b/i.test(low)) {
    participants = allMemberIds;
  } else {
    const mentioned = findMentionedMembers(low, aliases, true);
    if (mentioned.length > 0) {
      participants = allMemberIds.filter((id) => mentioned.includes(id));
    }
  }

  // Check for payer mention
  const nonSelfKeys = [...aliases.keys()].sort((a, b) => b.length - a.length);
  if (nonSelfKeys.length > 0) {
    const pRe = new RegExp(`\\b(${nonSelfKeys.map(escapeRegExp).join("|")})\\s+paid\\b`, "i");
    const pm = low.match(pRe);
    if (pm?.[1]) {
      const id = aliases.get(pm[1].toLowerCase());
      if (id !== undefined) payerId = id;
    }
    const ratioRe = new RegExp(
      `\\b(\\d+(?:\\.\\d+)?)\\s*[:/]\\s*(\\d+(?:\\.\\d+)?)\\s+(${nonSelfKeys.map(escapeRegExp).join("|")})\\s*(?:/|and|,)\\s*(${nonSelfKeys.map(escapeRegExp).join("|")})\\b`,
      "i",
    );
    const rm = low.match(ratioRe);
    if (rm && rm[1] && rm[2] && rm[3] && rm[4]) {
      const m1 = aliases.get(rm[3].toLowerCase());
      const m2 = aliases.get(rm[4].toLowerCase());
      if (m1 && m2 && m1 !== m2) {
        weighted = [
          { memberId: m1, weight: Number.parseFloat(rm[1]) },
          { memberId: m2, weight: Number.parseFloat(rm[2]) },
        ];
        splitMode = "shares";
      }
    }
  }

  // If previous description was generic "Expense", try taking non-member words as description
  if (description === "Expense") {
    let cleaned = answer;
    if (nonSelfKeys.length > 0) {
      cleaned = cleaned.replace(new RegExp(`\\b(?:${nonSelfKeys.map(escapeRegExp).join("|")})\\b`, "gi"), " ");
    }
    cleaned = cleaned
      .replace(/\b(everyone|all|of|us|except|without|for|with|and|paid|just|only)\b/gi, " ")
      .replace(/[,.;:]+/g, " ")
      .replace(/\s+/g, " ")
      .trim();
    if (cleaned.length > 0) {
      description = cleaned.charAt(0).toUpperCase() + cleaned.slice(1);
      const detected = detectCategory(cleaned);
      if (detected !== "Other") category = detected;
    }
  }

  const shares =
    weighted !== null
      ? computeWeightedShares(previous.amount, weighted, payerId)
      : computeEqualShares(previous.amount, participants.length > 0 ? participants : [payerId], payerId);

  const remainingDoubt = previous.doubtfulFields.filter((f) => {
    if (f === "description" && description !== "Expense") return false;
    if (f === "shares" && participants.length > 0) return false;
    return true;
  });

  return {
    ...previous,
    description,
    payerId,
    category,
    splitMode,
    shares,
    doubtfulFields: remainingDoubt,
  };
}

/**
 * Rules-first natural-language edit proposal parser for an existing confirmed expense.
 * Supports: "make it 60/40 Ana/Bo", "Chi wasn't there", "add Bo", "it was 52",
 * "Bo paid", "category fun", "rename to Late dinner", "void this", "restore it".
 */
export function parseEditProposalRules(
  instruction: string,
  expense: KittyExpense,
  members: readonly KittyMember[],
  baseCurrency: string,
  callerMemberId: NodeId | null,
): EditProposal | null {
  const trimmed = instruction.trim();
  if (!trimmed) return null;
  const low = trimmed.toLowerCase().replaceAll(/[’‘]/g, "'");
  const aliases = memberAliases(members, callerMemberId);
  const allMemberIds = members.map((m) => m.id);
  const memberName = (id: NodeId) => members.find((m) => m.id === id)?.name ?? id;

  // Void / restore
  if (/\b(delete|void|scrap)\b|\b(remove|cancel|drop)\s+(this|it)\b/.test(low)) {
    if (expense.voided) return null;
    return {
      expenseId: expense.id,
      changes: [{ field: "voided", old: false, new: true }],
      patch: { voided: true },
      summary: "Voided",
      prompt: trimmed,
    };
  }
  if (/\b(restore|undelete|unvoid|bring\s+(?:it\s+)?back)\b/.test(low)) {
    if (!expense.voided) return null;
    return {
      expenseId: expense.id,
      changes: [{ field: "voided", old: true, new: false }],
      patch: { voided: false },
      summary: "Restored",
      prompt: trimmed,
    };
  }

  const nameKeys = [...aliases.keys()].sort((a, b) => b.length - a.length);
  const P = nameKeys.length > 0 ? `(${nameKeys.map(escapeRegExp).join("|")})` : "";

  const changes: KittyEditChange[] = [];
  const patch: {
    description?: string;
    amount?: number;
    origAmount?: number;
    payerId?: NodeId;
    category?: ExpenseCategory;
    shares?: readonly { readonly memberId: NodeId; readonly weight: number }[];
  } = {};

  // Split changes
  let nextShares: { memberId: NodeId; weight: number }[] | null = null;
  let ratioMatched = false;

  if (P.length > 0) {
    const ratioRe = new RegExp(
      `(\\d+(?:\\.\\d+)?)\\s*[:/]\\s*(\\d+(?:\\.\\d+)?)(?:\\s*[:/]\\s*(\\d+(?:\\.\\d+)?))?\\s+${P}\\s*(?:/|and|,|&)\\s*${P}(?:\\s*(?:/|and|,|&)\\s*${P})?`,
      "i",
    );
    const rm = low.match(ratioRe);
    if (rm && rm[1] && rm[2] && rm[4] && rm[5]) {
      const m1 = aliases.get(rm[4].toLowerCase());
      const m2 = aliases.get(rm[5].toLowerCase());
      const w1 = Number.parseFloat(rm[1]);
      const w2 = Number.parseFloat(rm[2]);
      if (m1 && m2 && m1 !== m2 && w1 > 0 && w2 > 0) {
        ratioMatched = true;
        nextShares = [
          { memberId: m1, weight: w1 },
          { memberId: m2, weight: w2 },
        ];
        if (rm[3] && rm[6]) {
          const m3 = aliases.get(rm[6].toLowerCase());
          const w3 = Number.parseFloat(rm[3]);
          if (m3 && m3 !== m1 && m3 !== m2 && w3 > 0) {
            nextShares.push({ memberId: m3, weight: w3 });
          }
        }
      }
    }

    if (!ratioMatched) {
      let currentIds = expense.shares.map((s) => s.memberId);
      let touchedSplit = false;
      const drop = (name: string) => {
        const id = aliases.get(name.toLowerCase());
        if (id !== undefined) {
          currentIds = currentIds.filter((x) => x !== id);
          touchedSplit = true;
        }
      };
      const add = (name: string) => {
        const id = aliases.get(name.toLowerCase());
        if (id !== undefined && !currentIds.includes(id)) {
          currentIds.push(id);
          touchedSplit = true;
        }
      };

      for (const m of low.matchAll(
        new RegExp(`\\b${P}\\s+(?:wasn't|was not|weren't|didn't|did not|left|skipped|not there)\\b`, "gi"),
      )) {
        if (m[1]) drop(m[1]);
      }
      for (const m of low.matchAll(
        new RegExp(`\\b(?:without|except|not|take out|exclude|remove|drop)\\s+${P}\\b`, "gi"),
      )) {
        if (m[1]) drop(m[1]);
      }
      for (const m of low.matchAll(new RegExp(`\\b(?:add|include|plus)\\s+${P}\\b`, "gi"))) {
        if (m[1]) add(m[1]);
      }
      for (const m of low.matchAll(new RegExp(`\\b${P}\\s+(?:was there|joined|too|was in)\\b`, "gi"))) {
        if (m[1]) add(m[1]);
      }
      if (/\b(split|share)\s+(?:it\s+)?(?:evenly|equally)\b|\beveryone\b/.test(low)) {
        currentIds = allMemberIds.slice();
        touchedSplit = true;
      }

      if (touchedSplit && currentIds.length > 0) {
        const ordered = allMemberIds.filter((id) => currentIds.includes(id));
        nextShares = ordered.map((memberId) => ({ memberId, weight: 1 }));
      }
    }
  }

  if (nextShares !== null) {
    const oldSig = JSON.stringify(
      expense.shares.map((s) => [s.memberId, s.weight ?? 1]),
    );
    const newSig = JSON.stringify(nextShares.map((s) => [s.memberId, s.weight]));
    if (oldSig !== newSig) {
      const oldMap = Object.fromEntries(expense.shares.map((s) => [s.memberId, s.weight ?? 1]));
      const newMap = Object.fromEntries(nextShares.map((s) => [s.memberId, s.weight]));
      changes.push({ field: "shares", old: oldMap, new: newMap });
      patch.shares = nextShares;
    }
  }

  // Payer change
  if (P.length > 0) {
    const pm =
      low.match(new RegExp(`\\b${P}\\s+paid\\b`, "i")) ??
      low.match(new RegExp(`\\bpaid\\s+by\\s+${P}\\b`, "i"));
    if (pm?.[1]) {
      const newPayer = aliases.get(pm[1].toLowerCase());
      if (newPayer !== undefined && newPayer !== expense.payerId) {
        changes.push({ field: "payerId", old: expense.payerId, new: newPayer });
        patch.payerId = newPayer;
      }
    }
  }

  // Amount change (skip if ratio matched)
  if (!ratioMatched) {
    const am =
      low.match(
        /(?:it was|make it|amount(?:\s+is|\s+to|\s+was)?|total(?:\s+was|\s+is)?|change\s+(?:it\s+|the amount\s+)?to|should be|actually|was)\s*[€$£]?\s*(\d+(?:[.,]\d{1,2})?)/i,
      ) ?? low.match(/^\s*[€$£]?\s*(\d+(?:[.,]\d{1,2})?)\s*(?:€|\$|£|eur|euros?|usd|gbp)?\s*$/i);
    if (am?.[1]) {
      const major = Number.parseFloat(am[1].replace(",", "."));
      const minor = toMinorUnits(major, baseCurrency);
      if (minor > 0 && minor !== expense.amount) {
        changes.push({ field: "amount", old: expense.amount, new: minor });
        patch.amount = minor;
        if (expense.origCurrency.toUpperCase() === baseCurrency.toUpperCase()) {
          patch.origAmount = minor;
        }
      }
    }
  }

  // Category change
  const catRe = new RegExp(`\\b(${KITTY_CATEGORIES.map((c) => c.toLowerCase()).join("|")})\\b`, "i");
  const cm = low.match(catRe);
  if (cm?.[1]) {
    const matchedCat = KITTY_CATEGORIES.find((c) => c.toLowerCase() === cm[1]!.toLowerCase());
    if (matchedCat !== undefined && matchedCat !== expense.category) {
      changes.push({ field: "category", old: expense.category, new: matchedCat });
      patch.category = matchedCat;
    }
  }

  // Rename
  const nm = trimmed.match(/(?:rename(?:\s+it)?\s+to|call\s+it)\s+["“]?([^"”]+?)["”]?\s*$/i);
  if (nm?.[1]) {
    const nextDesc = nm[1].trim();
    if (nextDesc.length > 0 && nextDesc !== expense.description) {
      changes.push({ field: "description", old: expense.description, new: nextDesc });
      patch.description = nextDesc;
    }
  }

  if (changes.length === 0) return null;

  const summary = changes
    .map((c) => {
      if (c.field === "payerId") {
        return `Paid by: ${memberName(String(c.old))} → ${memberName(String(c.new))}`;
      }
      if (c.field === "category") return `Category: #${String(c.old).toLowerCase()} → #${String(c.new).toLowerCase()}`;
      if (c.field === "description") return `Name: “${String(c.old)}” → “${String(c.new)}”`;
      if (c.field === "shares") return "Split updated";
      if (c.field === "amount") return `Amount updated (${String(c.old)} → ${String(c.new)})`;
      return `${c.field} updated`;
    })
    .join("; ");

  return {
    expenseId: expense.id,
    changes,
    patch,
    summary,
    prompt: trimmed,
  };
}
