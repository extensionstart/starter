import { afterEach, describe, expect, it, vi } from "vitest";
import { consumeCredits, createCheckoutSession, createPortalSession, fetchPrices } from "../src/client";

const api = { apiUrl: "https://fn.test/api", idToken: "id-token" };

function mockFetch(status: number, body: unknown) {
  const fetchMock = vi.fn(async () => ({
    ok: status >= 200 && status < 300,
    status,
    json: async () => body,
  }));
  vi.stubGlobal("fetch", fetchMock);
  return fetchMock;
}

afterEach(() => vi.unstubAllGlobals());

describe("billing client", () => {
  it("posts the lookup key with the bearer token and returns the url", async () => {
    const fetchMock = mockFetch(200, { url: "https://checkout.stripe.test/s" });
    const url = await createCheckoutSession(api, "premium_monthly");
    expect(url).toBe("https://checkout.stripe.test/s");
    expect(fetchMock).toHaveBeenCalledWith("https://fn.test/api/billing/checkout", {
      method: "POST",
      headers: { Authorization: "Bearer id-token", "Content-Type": "application/json" },
      body: JSON.stringify({ lookupKey: "premium_monthly" }),
    });
  });

  it("portal posts without a body", async () => {
    const fetchMock = mockFetch(200, { url: "https://portal.stripe.test/p" });
    await createPortalSession(api);
    expect(fetchMock).toHaveBeenCalledWith("https://fn.test/api/billing/portal", {
      method: "POST",
      headers: { Authorization: "Bearer id-token", "Content-Type": "application/json" },
    });
  });

  it("surfaces the server's error message on non-OK", async () => {
    mockFetch(409, { error: "no billing account" });
    await expect(createPortalSession(api)).rejects.toThrow("no billing account");
  });

  it("falls back to a status message when the error body is empty", async () => {
    mockFetch(500, {});
    await expect(createCheckoutSession(api, "k")).rejects.toThrow(/500/);
  });

  it("rejects when a 200 has no url", async () => {
    mockFetch(200, {});
    await expect(createCheckoutSession(api, "k")).rejects.toThrow(/no url/);
  });
});

describe("consumeCredits", () => {
  const input = { feature: "summarize", idempotencyKey: "k-1" };

  it("posts the feature, amount and idempotency key, and returns the fresh balance", async () => {
    const fetchMock = mockFetch(200, { balance: 7, allowance: 10 });
    await expect(consumeCredits(api, input)).resolves.toEqual({ ok: true, balance: 7, allowance: 10 });
    expect(fetchMock).toHaveBeenCalledWith("https://fn.test/api/credits/consume", {
      method: "POST",
      headers: { Authorization: "Bearer id-token", "Content-Type": "application/json" },
      body: JSON.stringify({ ...input, amount: 1 }),
    });
  });

  it("402 is the normal out-of-credits answer, with the balance", async () => {
    mockFetch(402, { balance: 0, allowance: null });
    await expect(consumeCredits(api, input)).resolves.toEqual({
      ok: false,
      reason: "exhausted",
      balance: 0,
      allowance: null,
    });
  });

  it("any other non-OK answer throws: it never means the feature may run", async () => {
    mockFetch(409, { error: "not_enabled" });
    await expect(consumeCredits(api, input)).rejects.toThrow("not_enabled");
  });
});

describe("fetchPrices", () => {
  const row = {
    lookupKey: "premium_monthly",
    amount: 499,
    currency: "usd",
    interval: "month",
    intervalCount: 1,
    credits: null,
    monthlyCredits: null,
  };

  it("GETs the public catalog without a token and normalizes rows", async () => {
    const fetchMock = mockFetch(200, { prices: [{ ...row, currency: "USD" }, { junk: true }] });
    const prices = await fetchPrices(api.apiUrl);
    expect(fetchMock).toHaveBeenCalledWith("https://fn.test/api/billing/prices");
    expect(prices).toEqual([row]);
  });

  it("surfaces the server's error code", async () => {
    mockFetch(501, { error: "billing disabled" });
    await expect(fetchPrices(api.apiUrl)).rejects.toThrow("billing disabled");
  });

  it("rejects a body without prices", async () => {
    mockFetch(200, {});
    await expect(fetchPrices(api.apiUrl)).rejects.toThrow(/no prices/);
  });
});
