import { expect, it } from "vitest";
import { cachedPrices, parseCredits, toCatalogPrice } from "../src/billing/catalog.js";
import { mapEvent } from "../src/billing/stripe-adapter.js";
import type { CatalogPrice } from "../src/billing/types.js";

it("a malformed credit amount is no credit amount, in the picker and the webhook alike", () => {
  for (const value of ["0", "-5", "12.5", "500abc", "1,000", "1e3", "0x10"]) {
    expect(parseCredits(value), value).toBeNull();
  }
  const price = toCatalogPrice({ lookupKey: "pack", amount: 499, currency: "usd", metadata: { credits: "500abc" } });
  expect(price?.credits).toBeNull(); // the picker shows no pack…
  const deltas = mapEvent({
    id: "evt_1",
    type: "checkout.session.completed",
    created: 1,
    data: { object: { mode: "payment", client_reference_id: "u1", metadata: { uid: "u1", credits: "500abc" } } },
  });
  expect(deltas[0]?.credits).toBeUndefined(); // …and the webhook grants none
});

it("the public price list asks the provider at most once a minute, however many callers miss at once", async () => {
  const list: CatalogPrice[] = [];
  let clock = 0;
  let calls = 0;
  const prices = cachedPrices(
    () => {
      calls += 1;
      return Promise.resolve(list);
    },
    60_000,
    () => clock,
  );
  await Promise.all([prices(), prices(), prices()]);
  clock += 59_000;
  await prices();
  expect(calls).toBe(1);
  clock += 1_000;
  await prices();
  expect(calls).toBe(2);
});
