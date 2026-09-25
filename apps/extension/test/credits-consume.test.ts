import { describe, expect, it, vi } from "vitest";

vi.mock("#backend", () => ({ backend: { strategy: { getToken: () => Promise.resolve("id-token") } } }));

describe("consumeFeatureCredits", () => {
  it("sends a failed consume once more with the same idempotency key", async () => {
    vi.stubEnv("WXT_API_URL", "https://api.example.test");
    const keys: string[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn((_url: string, init: RequestInit) => {
        keys.push((JSON.parse(init.body as string) as { idempotencyKey: string }).idempotencyKey);
        // The first answer is lost on the way back; the server replays the recorded consume.
        if (keys.length === 1) return Promise.reject(new TypeError("Failed to fetch"));
        return Promise.resolve(new Response(JSON.stringify({ balance: 4, allowance: null })));
      }),
    );
    const { consumeFeatureCredits } = await import("@/entrypoints/background/billing");

    await expect(consumeFeatureCredits("summarize", 1)).resolves.toEqual({ ok: true, balance: 4 });
    expect(keys).toHaveLength(2);
    expect(keys[1]).toBe(keys[0]);
  });
});
