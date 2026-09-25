/**
 * The Edge Function's entry: the service client and the function's secrets
 * from the environment, the routes from app.ts.
 */
import { createApp } from "./app.ts";
import { createServiceClient } from "./store.ts";

Deno.serve(createApp({ supabase: createServiceClient(), env: (name) => Deno.env.get(name) }).fetch);
