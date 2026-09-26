/**
 * ============================================================================
 * EDIT THIS FILE FIRST — it rebrands the whole site.
 * ============================================================================
 *
 * This is your extension's public website (the one you link from your Chrome
 * Web Store listing). Every user-facing name, URL, and copy string on the
 * site reads from this file — the same "rebrand in one file" pattern as the
 * extension's `apps/extension/site.config.ts`. Change the values below,
 * run `pnpm --filter @extensionstart/site build`, deploy the `dist/` folder
 * anywhere static (Firebase Hosting, Netlify, Cloudflare Pages), done.
 *
 * The landing page ships with sample copy for an AI side-panel assistant:
 * replace it with yours, and the screenshots in public/screenshots/ with
 * your Chrome Web Store screenshots (1280x800 works; 2560x1600 is sharper).
 * Social proof (rating, users, reviews) ships empty and stays hidden until
 * you fill it in, so the page never shows numbers you don't have.
 *
 * Colors: the site uses the extension's palette (packages/ui/palettes/,
 * imported at the top of `src/styles/global.css`), so product and site
 * stay in sync. The setup wizard's Color palette question switches it.
 */
export const siteConfig: SiteConfig = {
  /** Extension name — HTML titles, header wordmark, footer. */
  name: "My Extension",

  /** What your extension does, in one sentence: the paragraph under the hero headline. */
  tagline: "Summaries, answers, and reply drafts for the page you are on, in a side panel next to it.",

  /** Meta description: search results and social previews. */
  description:
    "An AI assistant in your browser's side panel. Ask any page a question, get summaries that quote their source, and draft replies.",

  /**
   * Canonical site origin, NO trailing slash. Used for the sitemap,
   * robots.txt, and canonical URLs. Must match where you actually deploy.
   */
  url: "https://example.com",

  /** Shown in the footer and on the privacy/terms pages. */
  supportEmail: "support@example.com",

  urls: {
    /**
     * Your Chrome Web Store listing — every install button links here.
     * Get it after your first upload to the CWS developer dashboard, e.g.
     * "https://chromewebstore.google.com/detail/<your-extension-id>".
     * Leave "" until then: the buttons say "Coming soon" and stay disabled.
     */
    chromeWebStore: "",
    /** Optional: your Edge Add-ons listing. Edge visitors get "Add to Edge"; without it they install from the Chrome Web Store. */
    edgeAddons: "",
    /** Optional: your Firefox Add-ons listing. Firefox visitors get "Add to Firefox" only when it is set. */
    firefoxAddons: "",
    /** Optional: public GitHub repo. "" hides the footer link. */
    github: "",
  },

  hero: {
    /** The pill above the headline. "" text hides it; point it at a release in /changelog/. */
    announcement: { label: "New", text: "", href: "/changelog/" },
    /** Two-tone headline: the claim, then the qualifier in a lighter tone. */
    headline: "Ask any page a question.",
    headlineTone: "Get the answer in seconds.",
  },

  /**
   * The line under the install button. Copy the numbers from your store
   * listing; each part hides while it is "". `price` is your free-plan
   * word ("Free", "Free trial"), "" for a paid-only extension.
   */
  proof: {
    price: "Free",
    rating: "",
    ratingCount: "",
    users: "",
  },

  /** "Works in …" under the hero. Every Chromium browser installs from the Chrome Web Store. */
  browsers: ["Chrome", "Edge", "Brave", "Arc", "Opera"],

  /**
   * The hero picture: your first store screenshot, framed as a browser
   * window. `address` and `tabs` are the fake address bar and tab titles.
   */
  stage: {
    image: "/screenshots/ask.webp",
    alt: "The side panel answering a question about an article, with each quote marked on the page",
    address: "civicreview.example/cities/tiny-forests",
    tabs: ["Why cities are planting tiny forests", "Receive events with webhooks"],
  },

  /** How it works: a real sequence, so the three steps are numbered. */
  steps: {
    title: "Three steps to your first answer.",
    titleTone: "About a minute.",
    items: [
      {
        title: "Add it to your browser",
        body: "Chrome asks once for access to the pages you use it on. No account needed to start.",
      },
      {
        title: "Pin it to the toolbar",
        body: "Open the puzzle menu and pin the extension. It is then one click away on every tab.",
      },
      {
        title: "Ask about the page",
        body: "Open the side panel and ask a question, or pick Summarize. Answers quote the page so you can check them.",
      },
    ],
    /** The third step's picture: a message sent in your extension, and its input's placeholder. */
    chat: { message: "What is the main point?", placeholder: "Ask about this page" },
  },

  /**
   * Feature rows, image and text alternating. `plan` labels which plan has
   * it (`paid` tints the label). `crop` picks the part of the screenshot in
   * view: x and y from 0 (left, top) to 100 (right, bottom), zoom 1.2 shows
   * the full width, higher zooms in.
   */
  features: {
    title: "Everything you need in one side panel.",
    titleTone: "On any page you read.",
    items: [
      {
        plan: "Free",
        title: "Summaries you can check",
        body: "Get the key points of an article, a docs page, or a long thread before you decide to read it. Each point links to its place on the page.",
        points: ["Short, detailed, or bullet summaries", "Copy or export in one click"],
        image: "/screenshots/summarize.webp",
        alt: "A summary and five key points of a docs page in the side panel",
        crop: { x: 100, y: 0, zoom: 2.1 },
      },
      {
        plan: "Free",
        title: "Explain anything you select",
        body: "Select a sentence and pick Explain, Rewrite, or Translate. The answer opens next to the text, without leaving the page.",
        points: ["Works on any page with text", "Ask a follow-up in the side panel"],
        image: "/screenshots/explain.webp",
        alt: "An explanation of a selected sentence, shown right below it on the page",
        crop: { x: 40, y: 62, zoom: 2 },
      },
      {
        plan: "Pro",
        paid: true,
        title: "Draft replies to email and messages",
        body: "Open an email, pick a tone, and insert the draft into the reply box. Edit it like anything you typed yourself.",
        points: ["Friendly, direct, or formal", "Inserts where you are typing"],
        image: "/screenshots/reply.webp",
        alt: "A reply drafted in the side panel next to an email",
        crop: { x: 100, y: 0, zoom: 2.1 },
      },
    ],
  },

  /**
   * Plans. Type the amounts your payment provider charges and keep them in
   * sync with it (the extension's plan picker reads live prices; this static
   * page cannot). An empty `plans` list hides the section and its nav link.
   */
  pricing: {
    title: "Free to start.",
    titleTone: "Pro when you need more.",
    plans: [
      {
        name: "Free",
        price: "$0",
        period: "",
        note: "No card needed",
        features: ["20 questions a day", "Page summaries", "Explain and translate text", "Works on every site"],
      },
      {
        name: "Pro",
        price: "$8",
        period: "/ month",
        note: "or $72 a year",
        badge: "7-day free trial",
        featured: true,
        features: [
          "Unlimited questions",
          "Reply drafts and rewrites",
          "Detailed summaries of long pages",
          "Priority email support",
        ],
      },
    ],
    footnote: "Upgrade from the side panel. Cancel any time.",
  },

  /**
   * Store reviews, quoted with the reviewer's permission. The section stays
   * hidden while the list is empty. Shape:
   *   { quote: "It answers with a quote, so I can check it.", author: "Priya N.", date: "August 2026" },
   */
  reviews: [],

  faq: [
    {
      question: "What does it send to the AI model?",
      answer:
        "The text of the page you ask about, and your question. Nothing is sent until you ask, and nothing runs in the background.",
    },
    {
      question: "Is it free?",
      answer:
        "Yes. The free plan includes 20 questions a day, page summaries, and explanations. Pro removes the daily limit and adds reply drafts.",
    },
    {
      question: "Does it work in Edge, Brave, and Arc?",
      answer: "Yes. Every browser built on Chromium installs it from the Chrome Web Store.",
    },
    {
      question: "Can I check where an answer comes from?",
      answer: "Yes. Answers quote the page, and each quote is marked on the page so you can read it in context.",
    },
    {
      question: "How do I cancel Pro?",
      answer:
        "Open the side panel, then Account, then Manage plan. You keep Pro until the end of the period you paid for.",
    },
  ],

  /** The closing band above the footer. */
  cta: {
    headline: "Ask your first question.",
    body: "Free to start. Works in Chrome, Edge, Brave, and Arc.",
  },
  // module:payments-paddle:start

  /**
   * Only for the Paddle payment provider: /pay is the "default payment
   * link" page Paddle opens to complete a checkout (set it under Paddle >
   * Checkout > Checkout settings, and approve this site's domain under
   * Website approval). Paste the client-side token from Paddle > Developer
   * tools > Authentication; leave "" while Paddle is not your provider: the
   * page then says it is unused. sandbox: true targets the sandbox seller
   * account while you test.
   */
  paddle: {
    clientToken: "",
    sandbox: true,
  },
  // module:payments-paddle:end
};

export interface SiteConfig {
  name: string;
  tagline: string;
  description: string;
  url: string;
  supportEmail: string;
  urls: { chromeWebStore: string; edgeAddons: string; firefoxAddons: string; github: string };
  hero: { announcement: { label: string; text: string; href: string }; headline: string; headlineTone: string };
  proof: { price: string; rating: string; ratingCount: string; users: string };
  browsers: string[];
  stage: { image: string; alt: string; address: string; tabs: string[] };
  steps: {
    title: string;
    titleTone: string;
    items: Array<{ title: string; body: string }>;
    chat: { message: string; placeholder: string };
  };
  features: {
    title: string;
    titleTone: string;
    items: Array<{
      plan: string;
      paid?: boolean;
      title: string;
      body: string;
      points: string[];
      image: string;
      alt: string;
      crop: { x: number; y: number; zoom: number };
    }>;
  };
  pricing: {
    title: string;
    titleTone: string;
    plans: Array<{
      name: string;
      price: string;
      period: string;
      note: string;
      badge?: string;
      featured?: boolean;
      features: string[];
    }>;
    footnote: string;
  };
  reviews: Array<{ quote: string; author: string; date: string }>;
  faq: Array<{ question: string; answer: string }>;
  cta: { headline: string; body: string };
  paddle: { clientToken: string; sandbox: boolean }; // module:payments-paddle
}
