/**
 * The Firestore store and the credit spend on the emulator: the two writes
 * that must happen once, however often they are asked for.
 */
import { initializeApp } from "firebase-admin/app";
import { expect, it } from "vitest";
import { consumeFirestoreCredits, createFirestoreEntitlementStore } from "../src/billing/firestore-store.js";
import { DEFAULT_ENTITLEMENTS, type EntitlementDoc } from "../src/billing/types.js";

// A project of its own: the rules test clears its project between tests.
initializeApp({ projectId: "demo-extensionstart-store" });
const store = createFirestoreEntitlementStore();

it("applies a webhook event once, however often it is delivered", async () => {
  const uid = crypto.randomUUID();
  const grant = {
    uid,
    mutate: (doc: EntitlementDoc | null) => ({
      ...(doc ?? DEFAULT_ENTITLEMENTS),
      creditsRemaining: (doc?.creditsRemaining ?? 0) + 10,
    }),
  };
  await expect(store.applyEvent(`evt_${uid}`, [grant])).resolves.toHaveLength(1);
  await expect(store.applyEvent(`evt_${uid}`, [grant])).resolves.toBeNull();
  expect((await store.get(uid))?.creditsRemaining).toBe(10);
});

it("spends credits once per key, never more than there are, and loses none to a grant at the same moment", async () => {
  const uid = crypto.randomUUID();
  const add = (amount: number) => (doc: EntitlementDoc | null) => ({
    ...(doc ?? DEFAULT_ENTITLEMENTS),
    creditsRemaining: (doc?.creditsRemaining ?? 0) + amount,
    packCreditsRemaining: (doc?.packCreditsRemaining ?? 0) + amount,
  });
  const spend = (idempotencyKey: string, amount: number) =>
    consumeFirestoreCredits(uid, { idempotencyKey, amount, feature: "summarize" });
  await store.applyEvent(`evt_a_${uid}`, [{ uid, mutate: add(10) }]);

  await expect(spend("key-0001", 4)).resolves.toMatchObject({ ok: true, balance: 6 });
  await expect(spend("key-0001", 4)).resolves.toMatchObject({ ok: true, balance: 6 });
  await expect(spend("key-0002", 7)).resolves.toMatchObject({ ok: false, balance: 6 });

  await Promise.all([
    store.applyEvent(`evt_b_${uid}`, [{ uid, mutate: add(10) }]),
    spend("key-0003", 1),
    spend("key-0004", 1),
  ]);
  expect((await store.get(uid))?.creditsRemaining).toBe(14);
});
