import { defineCollection } from "astro:content";
import { glob } from "astro/loaders";
import { z } from "astro/zod";

/**
 * Help center articles — Markdown files in src/content/help/, rendered at
 * /help/<file-name>/ with an index at /help/. `order` sorts the index.
 * The starter articles describe what the kit does out of the box; replace
 * every highlighted [FILL IN] and delete what your extension doesn't have.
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
