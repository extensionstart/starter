import { describe, expect, it } from "vitest";
import { defineMessaging } from "../src/messaging";

interface Protocol {
  echo(data: string): string;
  boom(data: void): never;
  double(data: { n: number }): number;
  orphan(data: void): void;
}

const { sendMessage, onMessage } = defineMessaging<Protocol>();

describe("defineMessaging", () => {
  it("round-trips a typed message to its handler", async () => {
    const off = onMessage("echo", (data) => `echo:${data}`);
    await expect(sendMessage("echo", "hi")).resolves.toBe("echo:hi");
    off();
  });

  it("passes structured data and returns structured results", async () => {
    const off = onMessage("double", ({ n }) => n * 2);
    await expect(sendMessage("double", { n: 21 })).resolves.toBe(42);
    off();
  });

  it("rejects the sender when the handler throws", async () => {
    const off = onMessage("boom", () => {
      throw new Error("handler exploded");
    });
    await expect(sendMessage("boom")).rejects.toThrow("handler exploded");
    off();
  });

  it("keeps a thrown error's string code (typed errors survive the boundary)", async () => {
    const off = onMessage("boom", () => {
      throw Object.assign(new Error("closed the window"), { code: "cancelled" });
    });
    await expect(sendMessage("boom")).rejects.toMatchObject({ message: "closed the window", code: "cancelled" });
    off();
  });

  it("rejects when no handler answers the type", async () => {
    await expect(sendMessage("orphan")).rejects.toThrow(/message port closed|no handler/i);
  });

  it("throws on duplicate handler registration for the same type", () => {
    const off = onMessage("echo", (d) => d);
    expect(() => onMessage("echo", (d) => d)).toThrow(/duplicate/);
    off();
  });

  it("unsubscribing a handler makes the type unreachable again", async () => {
    const off = onMessage("echo", (d) => d);
    off();
    await expect(sendMessage("echo", "gone")).rejects.toThrow();
  });
});
