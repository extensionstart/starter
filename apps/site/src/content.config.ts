import { defineCollection } from "astro:content";
import { glob } from "astro/loaders";
import { z } from "astro/zod";

/**
 * Help center articles: Markdown files in src/content/help/, each served at
 * /help/<file-name>/ and listed at /help/ by `order`. The starter articles
 * describe the kit as it ships. Replace every highlighted [FILL IN] and
 * delete what your extension doesn't have.
 */
const help = defineCollection({
  loader: glob({ pattern: "**/*.md", base: "./src/content/help" }),
  schema: z.object({
    title: z.string(),
    /** One sentence: the index card and the meta description. */
    description: z.string(),
    order: z.number(),
  }),
});

export const collections = { help };
