/**
 * Firestore security-rules unit tests. Runs against the Firestore
 * emulator — not part of the normal `pnpm test` run:
 *
 *   pnpm test:rules     (wraps `firebase emulators:exec`, needs Java)
 *
 * CI runs this in the dedicated `rules` job.
 */
import { readFileSync } from "node:fs";
import { afterAll, beforeAll, beforeEach, describe, it } from "vitest";
import {
  assertFails,
  assertSucceeds,
  initializeTestEnvironment,
  type RulesTestEnvironment,
} from "@firebase/rules-unit-testing";
import { doc, getDoc, setDoc, deleteDoc } from "firebase/firestore";

let env: RulesTestEnvironment;

beforeAll(async () => {
  env = await initializeTestEnvironment({
    projectId: "demo-extensionstart",
    firestore: { rules: readFileSync("firestore.rules", "utf8") },
  });
});

afterAll(async () => {
  await env.cleanup();
});

beforeEach(async () => {
  await env.clearFirestore();
  // Seed as the server would (Admin SDK bypasses rules).
  await env.withSecurityRulesDisabled(async (context) => {
    const db = context.firestore();
    await setDoc(doc(db, "customers/alice"), { paid: true, status: "active", creditsRemaining: 500 });
    await setDoc(doc(db, "customers/alice/credit_ledger/consume_k1"), { amount: 1, balanceAfter: 499 });
    await setDoc(doc(db, "usage/alice"), { sessions: 3 });
    await setDoc(doc(db, "billing_events/evt_1"), { processedAt: 1 });
    await setDoc(doc(db, "broadcasts/launch"), { message: "hi", level: "info" });
  });
});

const alice = () => env.authenticatedContext("alice").firestore();
const mallory = () => env.authenticatedContext("mallory").firestore();
const anon = () => env.unauthenticatedContext().firestore();

describe("customers/{uid}", () => {
  it("owner can read their own entitlements", async () => {
    await assertSucceeds(getDoc(doc(alice(), "customers/alice")));
  });

  it("other users cannot read someone else's entitlements", async () => {
    await assertFails(getDoc(doc(mallory(), "customers/alice")));
  });

  it("unauthenticated reads are denied", async () => {
    await assertFails(getDoc(doc(anon(), "customers/alice")));
  });

  it("no client write — not even the owner granting themselves paid", async () => {
    await assertFails(setDoc(doc(alice(), "customers/alice"), { paid: true }));
    await assertFails(deleteDoc(doc(alice(), "customers/alice")));
  });

  it("no client write to the credit balance", async () => {
    await assertFails(setDoc(doc(alice(), "customers/alice"), { creditsRemaining: 999999 }));
  });

  it("credit_ledger is server-only, even for its owner", async () => {
    await assertFails(getDoc(doc(alice(), "customers/alice/credit_ledger/consume_k1")));
    await assertFails(setDoc(doc(alice(), "customers/alice/credit_ledger/consume_k2"), { amount: -100 }));
    await assertFails(deleteDoc(doc(alice(), "customers/alice/credit_ledger/consume_k1")));
  });
});

describe("server-only collections", () => {
  it("usage/{uid} is invisible even to its own user", async () => {
    await assertFails(getDoc(doc(alice(), "usage/alice")));
    await assertFails(setDoc(doc(alice(), "usage/alice"), { sessions: 999 }));
  });

  it("billing_events dedupe markers are locked", async () => {
    await assertFails(getDoc(doc(alice(), "billing_events/evt_1")));
    await assertFails(deleteDoc(doc(alice(), "billing_events/evt_1")));
  });
});

describe("broadcasts", () => {
  it("public read, no client writes", async () => {
    await assertSucceeds(getDoc(doc(anon(), "broadcasts/launch")));
    await assertFails(setDoc(doc(alice(), "broadcasts/launch"), { message: "spam" }));
  });
});

describe("default deny", () => {
  it("unknown collections are locked", async () => {
    await assertFails(getDoc(doc(alice(), "secrets/anything")));
    await assertFails(setDoc(doc(alice(), "randomCollection/x"), { a: 1 }));
  });
});
