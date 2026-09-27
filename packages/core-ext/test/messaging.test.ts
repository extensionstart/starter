import { describe, expect, it } from "vitest";
import { defineMessaging } from "../src/messaging";

interface Protocol {
  echo(data: string): string;
  boom(data: void): never;
  orphan(data: void): void;
}

const { sendMessage, onMessage } = defineMessaging<Protocol>();

describe("defineMessaging", () => {
  it("round-trips a typed message to its handler", async () => {
    const off = onMessage("echo", (data) => `echo:${data}`);
    await expect(sendMessage("echo", "hi")).resolves.toBe("echo:hi");
    off();
  });

  it("rejects the sender when the handler throws, keeping the error's code (typed errors survive the boundary)", async () => {
    const off = onMessage("boom", () => {
      throw Object.assign(new Error("closed the window"), { code: "cancelled" });
    });
    await expect(sendMessage("boom")).rejects.toMatchObject({ message: "closed the window", code: "cancelled" });
    off();
  });

  it("rejects when no handler answers the type", async () => {
    await expect(sendMessage("orphan")).rejects.toThrow(/message port closed|no handler/i);
  });
});
