import { describe, expect, it } from "vitest";
import { isReturnPage } from "@/utils/checkout-tabs";

const HOSTING = "https://my-proj.web.app";
const SUPABASE_API = "https://abc.supabase.co/functions/v1/api";

describe("isReturnPage", () => {
  it("closes on our return pages, on either stack", () => {
    expect(isReturnPage(`${HOSTING}/success?session_id=cs_1`, "https://checkout.stripe.com")).toBe(true);
    expect(isReturnPage(`${HOSTING}/cancel.html`, "https://checkout.stripe.com")).toBe(true);
    expect(isReturnPage(`${HOSTING}/portal`, "https://billing.stripe.com")).toBe(true);
    expect(isReturnPage(`${SUPABASE_API}/return/success`, "https://checkout.stripe.com")).toBe(true);
    expect(isReturnPage(`${SUPABASE_API}/return/portal`, "https://billing.stripe.com")).toBe(true);
  });

  it("keeps a provider's own page open, even one whose path looks like ours", () => {
    // A customer portal at /<org>/portal on the provider's origin: the tab we opened.
    expect(isReturnPage("https://billing.example.com/acme/portal?token=t", "https://billing.example.com")).toBe(false);
    // module:payments-polar:start
    expect(isReturnPage("https://polar.sh/acme/portal?customer_session_token=t", "https://polar.sh")).toBe(false);
    expect(isReturnPage("https://sandbox.polar.sh/acme/portal", "https://sandbox.polar.sh")).toBe(false);
    // module:payments-polar:end
  });

  it("ignores everything else", () => {
    expect(isReturnPage("https://checkout.stripe.com/c/pay/cs_1", "https://checkout.stripe.com")).toBe(false);
    expect(isReturnPage(`${HOSTING}/successful-story`, "https://checkout.stripe.com")).toBe(false);
    expect(isReturnPage("not a url", "https://checkout.stripe.com")).toBe(false);
  });
});
