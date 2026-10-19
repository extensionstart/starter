/**
 * The "Next" list a wizard run ends with: only the commands still to run,
 * each with the docs section that explains it. A setup step that ran and
 * failed names its rerun and why; one that never ran names what it needs
 * first. Nothing repeats what the run read earlier, since the buyer may
 * have acted since.
 */

export const DOCS = "https://extensionstart.com/docs";

/**
 * For when a new project refused the rules deploy. The payments step's API
 * deploy ships the rules too, so a full run names this only when billing
 * is off.
 */
export const RULES_LATER =
  "Firestore rules: from backend/functions, firebase deploy --only firestore:rules (a new project refuses them for a few minutes)";

/** No colors: plain text unless the caller passes a palette. */
const PLAIN = { dim: String };

/** @typedef {{ ok: boolean, projectId?: string, ref?: string, reason?: string, rules?: boolean }} StepResult */

/**
 * @param {{
 *   installed?: boolean,
 *   backend: "firebase" | "supabase",
 *   firebaseCli: { installed: boolean, email: string | null } | null,
 *   firebase: StepResult | null,
 *   supabase: StepResult | null,
 *   billingKept: boolean,
 *   provider: string | null,
 *   payments: { ok: boolean, doctor?: boolean } | null,
 *   placeholders?: string[],
 * }} state
 *   installed: false when the clone has no node_modules yet
 *   firebase/supabase/payments: the step's result, null when it did not run
 *   placeholders: the kit's assets still in the clone (lib/placeholders.js)
 * @param {{ dim: (text: string) => string }} [c]
 * @returns {string[]}
 */
export function nextSteps(state, c = PLAIN) {
  const steps = [
    // Prettier, once installed, lays out the prune's edits the way CI checks them.
    ...(state.installed === false
      ? [`pnpm install && pnpm format ${c.dim("the kit's packages, then CI's layout")}`]
      : []),
    `pnpm dev ${c.dim("then chrome://extensions → Load unpacked → apps/extension/.output/chrome-mv3-dev")}`,
  ];

  if (state.backend === "firebase") {
    const rerun = `pnpm create extstart --firebase ${c.dim(`${DOCS}/getting-started/wizard/#the-firebase-project`)}`;
    const result = state.firebase;
    if (result === null) {
      const cli = state.firebaseCli;
      if (cli && !cli.installed)
        steps.push(`Sign-in: npm i -g firebase-tools && firebase login --reauth, then ${rerun}`);
      else if (cli && cli.email === null) steps.push(`Sign-in: firebase login --reauth, then ${rerun}`);
      else steps.push(`Sign-in: ${rerun}`);
    } else if (!result.ok) {
      steps.push(
        result.reason === "no-database" && result.projectId
          ? `Firestore database: create it (https://console.firebase.google.com/project/${result.projectId}/firestore), then ${rerun}`
          : `Firebase: fix what the step printed above, then ${rerun}`,
      );
    } else if (result.rules === false && !state.billingKept) {
      // With billing kept, the payments deploy (done, or named below) ships the rules.
      steps.push(RULES_LATER);
    }
  } else {
    const rerun = `pnpm create extstart --supabase ${c.dim(`${DOCS}/getting-started/wizard/#the-supabase-project`)}`;
    const result = state.supabase;
    /** @type {Record<string, string>} */
    const failures = { "schema-failed": "the schema is not applied", "deploy-failed": "the API is not deployed" };
    if (result === null) steps.push(`Backend: ${rerun}`);
    else if (!result.ok) {
      const what = failures[result.reason ?? ""];
      steps.push(
        result.ref && what
          ? `Supabase project ${result.ref}: ${what} (the reason is above), then ${rerun}`
          : `Backend: fix what the step printed above, then ${rerun}`,
      );
    }
  }

  if (!state.billingKept) {
    // The API still serves the billing routes; this switches them off (501).
    steps.push(
      state.backend === "supabase"
        ? "Billing is off: cd backend && supabase secrets set BILLING_DISABLED=true"
        : "Billing is off: set BILLING_DISABLED=true in backend/functions/.env",
    );
  } else if (state.payments?.ok) {
    if (state.payments.doctor === false) {
      steps.push(
        state.backend === "supabase"
          ? `Payments with ${state.provider} are stored; the API did not answer yet: pnpm create extstart --supabase deploys it`
          : `Payments with ${state.provider} are deployed; pnpm run doctor in backend/functions names what is still red`,
      );
    }
  } else {
    steps.push(
      `Payments with ${state.provider}: pnpm create extstart --payments-setup --payments ${state.provider} ${c.dim(`${DOCS}/getting-started/wizard/#payments`)}`,
    );
  }
  // The store listing needs the product's own icon and website.
  steps.push(...(state.placeholders ?? []));
  return steps;
}
