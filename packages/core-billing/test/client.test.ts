import { afterEach, expect, it, vi } from "vitest";
import { consumeCredits, createCheckoutSession } from "../src/client";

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

it("checkout sends the lookup key only, never a price id or an amount", async () => {
  const fetchMock = mockFetch(200, { url: "https://checkout.stripe.test/s" });
  await expect(createCheckoutSession(api, "premium_monthly")).resolves.toBe("https://checkout.stripe.test/s");
  expect(fetchMock).toHaveBeenCalledWith("https://fn.test/api/billing/checkout", {
    method: "POST",
    headers: { Authorization: "Bearer id-token", "Content-Type": "application/json" },
    body: JSON.stringify({ lookupKey: "premium_monthly" }),
    signal: expect.any(AbortSignal),
  });
});

it("consumeCredits returns the server's fresh balance, and 402 is the normal out-of-credits answer", async () => {
  const input = { feature: "summarize", idempotencyKey: "k-1" };
  mockFetch(200, { balance: 7, allowance: 10 });
  await expect(consumeCredits(api, input)).resolves.toEqual({ ok: true, balance: 7, allowance: 10 });
  mockFetch(402, { balance: 0, allowance: null });
  await expect(consumeCredits(api, input)).resolves.toEqual({
    ok: false,
    reason: "exhausted",
    balance: 0,
    allowance: null,
  });
});

it("consumeCredits throws on any other non-OK answer: it never means the feature may run", async () => {
  mockFetch(409, { error: "not_enabled" });
  await expect(consumeCredits(api, { feature: "summarize", idempotencyKey: "k-1" })).rejects.toThrow("not_enabled");
});
