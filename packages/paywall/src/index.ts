// @extensionstart/paywall: what is free, what is on trial, and when to ask.
// The background runs definePaywall; every other surface uses the React
// pieces from @extensionstart/paywall/react. The evaluator stays internal.
export { cardTrialDays, type PaywallConfig, type Register } from "./config";
export type { Verdict, Wall, WallOrigin } from "./evaluator";
export { paywallCopy } from "./copy";
export { definePaywall } from "./paywall";
export { ACCESS_STORAGE_KEY, PAYWALL_STORAGE_KEY } from "./storage";
