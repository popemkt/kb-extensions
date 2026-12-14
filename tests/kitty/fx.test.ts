import { describe, expect, test } from "bun:test";
import {
  FRANKFURTER_HOST,
  fetchFrankfurterRate,
  resolveFxRate,
  type FetchLike,
} from "../../extensions/kitty/kitty/fx.ts";
import { rememberedFxRates } from "../../extensions/kitty/kitty/ledger.ts";

describe("Kitty FX resolution (Frankfurter ECB, stubbed HTTP)", () => {
  test("same currency returns rate 1 without making any HTTP call", async () => {
    let calls = 0;
    const stubFetch: FetchLike = async () => {
      calls += 1;
      throw new Error("should not be called");
    };
    const res = await resolveFxRate({
      fromCurrency: "EUR",
      toCurrency: "EUR",
      date: "2026-05-16",
      fetcher: stubFetch,
    });
    expect(calls).toBe(0);
    expect(res).toEqual({
      rate: 1,
      date: "2026-05-16",
      source: "same-currency",
      doubtful: false,
    });
  });

  test("fetches ECB rate for the expense date from api.frankfurter.dev/v1", async () => {
    const requestedUrls: string[] = [];
    const stubFetch: FetchLike = async (url) => {
      requestedUrls.push(url);
      return {
        ok: true,
        status: 200,
        json: async () => ({
          amount: 1,
          base: "USD",
          date: "2026-05-15",
          rates: { EUR: 0.9214 },
        }),
      };
    };

    const res = await resolveFxRate({
      fromCurrency: "USD",
      toCurrency: "EUR",
      date: "2026-05-16",
      fetcher: stubFetch,
    });

    expect(requestedUrls).toEqual([
      `https://${FRANKFURTER_HOST}/v1/2026-05-16?base=USD&symbols=EUR`,
    ]);
    expect(res).toEqual({
      rate: 0.9214,
      date: "2026-05-15",
      source: "frankfurter",
      doubtful: false,
    });
  });

  test("falls back to /v1/latest if historical date returns 404", async () => {
    const requestedUrls: string[] = [];
    const stubFetch: FetchLike = async (url) => {
      requestedUrls.push(url);
      if (url.includes("/v1/2099-01-01")) {
        return { ok: false, status: 404, json: async () => ({ message: "not found" }) };
      }
      return {
        ok: true,
        status: 200,
        json: async () => ({ amount: 1, base: "GBP", date: "2026-05-15", rates: { EUR: 1.172 } }),
      };
    };

    const res = await fetchFrankfurterRate("GBP", "EUR", "2099-01-01", stubFetch);
    expect(requestedUrls).toEqual([
      `https://${FRANKFURTER_HOST}/v1/2099-01-01?base=GBP&symbols=EUR`,
      `https://${FRANKFURTER_HOST}/v1/latest?base=GBP&symbols=EUR`,
    ]);
    expect(res).toEqual({ rate: 1.172, date: "2026-05-15" });
  });

  test("offline or error falls back to the group's last remembered rate", async () => {
    const offlineFetch: FetchLike = async () => {
      throw new Error("Network unreachable");
    };
    const res = await resolveFxRate({
      fromCurrency: "USD",
      toCurrency: "EUR",
      date: "2026-05-16",
      rememberedRates: { "USD->EUR": { rate: 0.915, date: "2026-05-14" } },
      fetcher: offlineFetch,
    });
    expect(res).toEqual({
      rate: 0.915,
      date: "2026-05-14",
      source: "group-last",
      doubtful: false,
    });
  });

  test("offline with no remembered rate falls back to manual entry without blocking Add", async () => {
    const errorFetch: FetchLike = async () => ({
      ok: false,
      status: 503,
      json: async () => ({}),
    });
    const res = await resolveFxRate({
      fromCurrency: "CHF",
      toCurrency: "EUR",
      date: "2026-05-16",
      rememberedRates: {},
      fetcher: errorFetch,
    });
    expect(res).toEqual({
      rate: 1,
      date: "2026-05-16",
      source: "manual",
      doubtful: true,
    });
  });

  test("when fetchEnabled is false, skips HTTP and uses remembered or manual rate", async () => {
    let calls = 0;
    const stubFetch: FetchLike = async () => {
      calls += 1;
      throw new Error("should not call network when disabled");
    };
    const res = await resolveFxRate({
      fromCurrency: "USD",
      toCurrency: "EUR",
      date: "2026-05-16",
      rememberedRates: { "USD->EUR": { rate: 0.92, date: "2026-05-15" } },
      fetchEnabled: false,
      fetcher: stubFetch,
    });
    expect(calls).toBe(0);
    expect(res.source).toBe("group-last");
    expect(res.rate).toBe(0.92);
  });

  test("rememberedFxRates ignores voided and draft expenses", () => {
    const base = {
      groupId: "g.1",
      description: "Test",
      origAmount: 10000,
      origCurrency: "USD",
      amount: 9200,
      fxSource: "frankfurter" as const,
      payerId: "m.ana",
      category: "Food" as const,
      via: "chat" as const,
      kind: "expense" as const,
      receipt: null,
      createdById: "m.ana",
      shares: [],
      items: [],
      edits: [],
    };
    const rates = rememberedFxRates(
      [
        { ...base, id: "e.1", date: "2026-05-10", fxRate: 0.91, fxDate: "2026-05-10", status: "confirmed", voided: false },
        { ...base, id: "e.2", date: "2026-05-15", fxRate: 0.99, fxDate: "2026-05-15", status: "confirmed", voided: true },
        { ...base, id: "e.3", date: "2026-05-16", fxRate: 0.85, fxDate: "2026-05-16", status: "draft", voided: false },
      ],
      "EUR",
    );
    expect(rates).toEqual({
      "USD->EUR": { rate: 0.91, date: "2026-05-10" },
    });
  });
});
