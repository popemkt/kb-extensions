export const FRANKFURTER_HOST = "api.frankfurter.dev";

export type FxSource = "frankfurter" | "group-last" | "manual" | "same-currency";

export interface RememberedFxRate {
  readonly rate: number;
  readonly date: string;
  readonly source?: FxSource;
}

export interface ResolvedFxRate {
  readonly rate: number;
  readonly date: string;
  readonly source: FxSource;
  readonly doubtful: boolean;
}

export type FetchLike = (
  input: string,
  init?: { readonly signal?: AbortSignal },
) => Promise<{
  readonly ok: boolean;
  readonly status: number;
  readonly json: () => Promise<unknown>;
}>;

const ISO_DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

/**
 * Fetch an ECB reference exchange rate from Frankfurter (`api.frankfurter.dev/v1`).
 * Returns null on any HTTP error, timeout, offline failure, or invalid payload — never throws.
 */
export async function fetchFrankfurterRate(
  fromCurrency: string,
  toCurrency: string,
  date: string,
  fetcher: FetchLike = fetch,
  timeoutMs = 4000,
): Promise<{ readonly rate: number; readonly date: string } | null> {
  const from = fromCurrency.trim().toUpperCase();
  const to = toCurrency.trim().toUpperCase();
  if (!/^[A-Z]{3}$/.test(from) || !/^[A-Z]{3}$/.test(to)) return null;
  if (from === to) return { rate: 1, date: ISO_DATE_RE.test(date) ? date : "" };

  const pathDate = ISO_DATE_RE.test(date) ? date : "latest";
  const query = `base=${encodeURIComponent(from)}&symbols=${encodeURIComponent(to)}`;

  const tryUrl = async (segment: string) => {
    const controller = typeof AbortController !== "undefined" ? new AbortController() : null;
    const timer =
      controller !== null ? setTimeout(() => controller.abort(), timeoutMs) : null;
    try {
      const url = `https://${FRANKFURTER_HOST}/v1/${segment}?${query}`;
      const res = await fetcher(url, controller ? { signal: controller.signal } : undefined);
      if (!res.ok) return null;
      const body = (await res.json()) as Record<string, unknown> | null;
      if (typeof body !== "object" || body === null) return null;
      const rates = body["rates"];
      if (typeof rates !== "object" || rates === null) return null;
      const rateVal = (rates as Record<string, unknown>)[to];
      if (typeof rateVal !== "number" || !Number.isFinite(rateVal) || rateVal <= 0) return null;
      const returnedDate =
        typeof body["date"] === "string" && ISO_DATE_RE.test(body["date"])
          ? body["date"]
          : ISO_DATE_RE.test(date)
            ? date
            : "";
      return { rate: rateVal, date: returnedDate };
    } catch {
      return null;
    } finally {
      if (timer !== null) clearTimeout(timer);
    }
  };

  const primary = await tryUrl(pathDate);
  if (primary !== null) return primary;
  if (pathDate !== "latest") {
    return await tryUrl("latest");
  }
  return null;
}

/**
 * Resolve an FX rate for a draft expense:
 * 1. Same currency -> rate 1, source "same-currency".
 * 2. Optional Frankfurter fetch for the expense date (when `fetchEnabled` is true).
 * 3. Offline / error / fetch off -> fall back to the group's last rate for that pair (`group-last`).
 * 4. If none remembered -> fall back to manual entry (`manual`, rate 1, marked doubtful) and never block Add.
 */
export async function resolveFxRate(args: {
  readonly fromCurrency: string;
  readonly toCurrency: string;
  readonly date: string;
  readonly rememberedRates?: Readonly<Record<string, RememberedFxRate>>;
  readonly fetchEnabled?: boolean;
  readonly fetcher?: FetchLike;
}): Promise<ResolvedFxRate> {
  const from = args.fromCurrency.trim().toUpperCase();
  const to = args.toCurrency.trim().toUpperCase();
  const fallbackDate = ISO_DATE_RE.test(args.date) ? args.date : new Date().toISOString().slice(0, 10);

  if (from === to) {
    return { rate: 1, date: fallbackDate, source: "same-currency", doubtful: false };
  }

  if (args.fetchEnabled !== false) {
    const fetched = await fetchFrankfurterRate(from, to, fallbackDate, args.fetcher);
    if (fetched !== null) {
      return {
        rate: fetched.rate,
        date: fetched.date || fallbackDate,
        source: "frankfurter",
        doubtful: false,
      };
    }
  }

  const pairKey = `${from}->${to}`;
  const remembered = args.rememberedRates?.[pairKey];
  if (remembered !== undefined && Number.isFinite(remembered.rate) && remembered.rate > 0) {
    return {
      rate: remembered.rate,
      date: remembered.date || fallbackDate,
      source: "group-last",
      doubtful: false,
    };
  }

  return {
    rate: 1,
    date: fallbackDate,
    source: "manual",
    doubtful: true,
  };
}
