import "fake-indexeddb/auto";
import { describe, expect, it } from "vitest";
import { indexedDbStorage } from "@/utils/supabase";

describe("indexedDbStorage (supabase-js session persistence)", () => {
  it("round-trips, overwrites and removes string values", async () => {
    const storage = indexedDbStorage("test-roundtrip");
    expect(await storage.getItem("sb-ref-auth-token")).toBeNull();
    await storage.setItem("sb-ref-auth-token", "session-1");
    await storage.setItem("sb-ref-auth-token", "session-2");
    expect(await storage.getItem("sb-ref-auth-token")).toBe("session-2");
    await storage.removeItem("sb-ref-auth-token");
    expect(await storage.getItem("sb-ref-auth-token")).toBeNull();
  });

  it("a second handle (a worker restart) reads what the first one wrote", async () => {
    await indexedDbStorage("test-restart").setItem("code-verifier", "v-1");
    expect(await indexedDbStorage("test-restart").getItem("code-verifier")).toBe("v-1");
  });
});
