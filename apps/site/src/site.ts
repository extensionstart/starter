/**
 * Edit this file first: it rebrands the whole site.
 *
 * This is your extension's public website, the one you link from your
 * Chrome Web Store listing. Every name, URL and line of copy on it reads
 * from here, the way the extension reads `apps/extension/site.config.ts`.
 * Change the values, run `pnpm --filter @extensionstart/site build`, and
 * deploy the `dist/` folder to any static host.
 *
 * The landing page ships with sample copy for an AI side-panel assistant.
 * Replace it with yours, and the images in public/screenshots/ with your
 * store screenshots (1280x800 works, 2560x1600 is sharper). Rating, users
 * and reviews ship empty and stay hidden until you fill them in, so the
 * page never shows numbers you don't have.
 *
 * Colors come from the extension's palette, imported at the top of
 * src/styles/global.css. The setup wizard's Color palette question
 * switches both.
 */
export const siteConfig: SiteConfig = {
  /** Your extension's name: page titles, the header and the footer. */
  name: "My Extension",

  /** What your extension does, in one sentence: the paragraph under the hero headline. */
  tagline: "Summaries, answers, and reply drafts for the page you are on, in a side panel next to it.",

  /** Meta description: search results and social previews. */
  description:
    "An AI assistant in your browser's side panel. Ask any page a question, get summaries that quote their source, and draft replies.",

  /**
   * Where the site is deployed, with no trailing slash. The sitemap,
   * robots.txt and canonical URLs are built from it.
   */
  url: "https://example.com",

  /** Your support address: the footer, the FAQ, the help center, the welcome page and the legal pages. */
  supportEmail: "support@example.com",

  urls: {
    /**
     * Your Chrome Web Store listing: every install button links here. You
     * get it after your first upload to the developer dashboard, e.g.
     * "https://chromewebstore.google.com/detail/<your-extension-id>".
     * Until then leave it "": the buttons say "Coming soon" and do nothing.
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
    /** The pill above the headline, hidden while `text` is "". Point it at a release in /changelog/. */
    announcement: { label: "New", text: "", href: "/changelog/" },
    /** Two-tone headline: the claim, then the qualifier in a lighter tone. */
    headline: "Ask any page a question.",
    headlineTone: "Get the answer in seconds.",
  },

  /**
   * The line under the install button. Copy the numbers from your store
   * listing; each part stays hidden while it is "". `price` is your free
   * plan's word ("Free", "Free trial"), or "" for a paid-only extension.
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
   * window. A shared link shows it too. `address` and `tabs` are the fake
   * address bar and tab titles.
   */
  stage: {
    image: "/screenshots/ask.webp",
    alt: "The side panel answering a question about an article, with each quote marked on the page",
    address: "civicreview.example/cities/tiny-forests",
    tabs: ["Why cities are planting tiny forests", "Receive events with webhooks"],
  },

  /**
   * How it works: three numbered steps. Each has a drawn picture, in order:
   * Chrome's install prompt, the pin menu, and a message in your extension.
   */
  steps: {
    title: "Three steps to your first answer.",
    titleTone: "About a minute.",
    items: [
      {
        title: "Add it to your browser",
        body: "Install it from the Chrome Web Store in one click. No account needed to start.",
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
    /**
     * The first step's picture is Chrome's install prompt. This is the line
     * it shows for your extension's access to websites, in Chrome's words,
     * or "" when it shows none. The kit's on-page demo (a content script on
     * every https page) brings this one; the wizard clears it when the demo
     * goes, and an extension with only activeTab shows none.
     */
    installWarning: "Read and change all your data on all websites", // module:billing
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
        plan: "Free", // module:billing
        title: "Summaries you can check",
        body: "Get the key points of an article, a docs page, or a long thread before you decide to read it. Each point links to its place on the page.",
        points: ["Short, detailed, or bullet summaries", "Copy or export in one click"],
        image: "/screenshots/summarize.webp",
        alt: "A summary and five key points of a docs page in the side panel",
        crop: { x: 100, y: 0, zoom: 2.1 },
      },
      {
        plan: "Free", // module:billing
        title: "Explain anything you select",
        body: "Select a sentence and pick Explain, Rewrite, or Translate. The answer opens next to the text, without leaving the page.",
        points: ["Works on any page with text", "Ask a follow-up in the side panel"],
        image: "/screenshots/explain.webp",
        alt: "An explanation of a selected sentence, shown right below it on the page",
        crop: { x: 40, y: 62, zoom: 2 },
      },
      {
        plan: "Pro", // module:billing
        paid: true, // module:billing
        title: "Draft replies to email and messages",
        body: "Open an email, pick a tone, and insert the draft into the reply box. Edit it like anything you typed yourself.",
        points: ["Friendly, direct, or formal", "Inserts where you are typing"],
        image: "/screenshots/reply.webp",
        alt: "A reply drafted in the side panel next to an email",
        crop: { x: 100, y: 0, zoom: 2.1 },
      },
    ],
  },

  // module:billing:start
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
  // module:billing:end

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
        "Open the side panel, then Account, then Manage billing. You keep Pro until the end of the period you paid for.",
    },
  ],

  /** The closing band above the footer. */
  cta: {
    headline: "Ask your first question.",
    body: "Free to start. Works in Chrome, Edge, Brave, and Arc.",
  },
  // module:payments-paddle:start

  /**
   * Paddle only: /pay is the "default payment link" Paddle opens to finish
   * a checkout. Set it under Paddle > Checkout > Checkout settings, and
   * approve this site's domain under Website approval. `clientToken` is the
   * client-side token from Paddle > Developer tools > Authentication; while
   * it is "", /pay says it is unused. `sandbox: true` uses the sandbox
   * seller account while you test.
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
    /** Absent in a free extension, which has no on-page demo. */
    installWarning?: string;
  };
  features: {
    title: string;
    titleTone: string;
    items: Array<{
      /** The plan chip above the feature; none without billing. */
      plan?: string;
      paid?: boolean;
      title: string;
      body: string;
      points: string[];
      image: string;
      alt: string;
      crop: { x: number; y: number; zoom: number };
    }>;
  };
  // module:billing:start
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
  // module:billing:end
  reviews: Array<{ quote: string; author: string; date: string }>;
  faq: Array<{ question: string; answer: string }>;
  cta: { headline: string; body: string };
  paddle: { clientToken: string; sandbox: boolean }; // module:payments-paddle
}
