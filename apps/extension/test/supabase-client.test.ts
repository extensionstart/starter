import "fake-indexeddb/auto";
import { describe, expect, it } from "vitest";
import { indexedDbStorage } from "@/utils/supabase";

describe("indexedDbStorage (supabase-js session persistence)", () => {
  it("a second handle (a worker restart) reads what the first one wrote", async () => {
    await indexedDbStorage("test-restart").setItem("code-verifier", "v-1");
    expect(await indexedDbStorage("test-restart").getItem("code-verifier")).toBe("v-1");
  });
});
