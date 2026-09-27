/** The Edge Function's entry: app.ts with the service client and the function's secrets. */
import { createApp } from "./app.ts";
import { createServiceClient } from "./store.ts";

Deno.serve(createApp({ supabase: createServiceClient(), env: (name) => Deno.env.get(name) }).fetch);
