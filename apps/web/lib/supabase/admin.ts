import 'server-only';

import { createClient as createSupabaseClient } from '@supabase/supabase-js';

/**
 * Privileged client for server-only operations that bypass Row Level Security
 * (admin user management, signed URL generation, scheduled jobs).
 *
 * ⚠️  NEVER import this from a Client Component and never expose the key it
 * uses — see security rules in the project documentation (§22).
 */
/**
 * Whether privileged operations can run. Pages that optionally use the admin
 * client (e.g. display-only authority checks) probe this first so a missing
 * key degrades to "not permitted" instead of crashing the page; actions that
 * cannot fulfil their purpose without it fail fast via createAdminClient().
 */
export function hasServiceRoleKey(): boolean {
  return Boolean(process.env.SUPABASE_SERVICE_ROLE_KEY?.trim());
}

export function createAdminClient() {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const serviceKey = process.env.SUPABASE_SERVICE_ROLE_KEY?.trim();

  if (!url) {
    throw new Error(
      'NEXT_PUBLIC_SUPABASE_URL is not set. Copy apps/web/.env.example to ' +
        'apps/web/.env.local and fill in your Supabase project URL.',
    );
  }
  if (!serviceKey) {
    throw new Error(
      'SUPABASE_SERVICE_ROLE_KEY is not set, so this admin operation cannot run. ' +
        'Get the service_role (secret) key from Supabase Dashboard → Project Settings → API, ' +
        'and set SUPABASE_SERVICE_ROLE_KEY in apps/web/.env.local (server-side only — never ' +
        'commit it, never prefix it with NEXT_PUBLIC_, and never set it in next.config). ' +
        'Then restart the web server.',
    );
  }

  return createSupabaseClient(url, serviceKey, {
    auth: { autoRefreshToken: false, persistSession: false },
  });
}
