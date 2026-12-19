/* Shared Supabase client for serverless API routes.
 * The leading underscore in the filename keeps Vercel from exposing
 * this file as a public route. */

import { createClient } from '@supabase/supabase-js';

let client = null;

export function getSupabase() {
  if (process.env.NODE_ENV === 'test' && globalThis.__supabaseMock) return globalThis.__supabaseMock;
  if (!process.env.SUPABASE_URL || !process.env.SUPABASE_SERVICE_ROLE_KEY) {
    return null;
  }
  if (!client) {
    client = createClient(
      process.env.SUPABASE_URL,
      process.env.SUPABASE_SERVICE_ROLE_KEY,
      { auth: { persistSession: false } }
    );
  }
  return client;
}
