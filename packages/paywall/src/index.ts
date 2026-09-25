// @extensionstart/paywall: three questions, one file: what is free, what is on trial, when to ask.
// The app uses definePaywall in the background and the React pieces
// (@extensionstart/paywall/react) everywhere else; the evaluator stays internal.
export { cardTrialDays, type PaywallConfig } from "./config";
export type { Verdict, Wall, WallOrigin } from "./evaluator";
export { paywallCopy } from "./copy";
export { definePaywall } from "./paywall";
export { ACCESS_STORAGE_KEY, PAYWALL_STORAGE_KEY } from "./storage";
