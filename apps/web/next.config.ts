import type { NextConfig } from 'next';

const nextConfig: NextConfig = {
  // The @rca/* workspace packages ship TypeScript source, not compiled output.
  transpilePackages: [
    '@rca/types',
    '@rca/shared',
    '@rca/validation',
    '@rca/config',
    '@rca/design-tokens',
  ],

  images: {
    formats: ['image/avif', 'image/webp'],
    remotePatterns: [
      {
        protocol: 'https',
        hostname: '**.supabase.co',
        pathname: '/storage/v1/object/public/**',
      },
    ],
  },

  // NOTE: no `env` block here. Next.js inlines `env` config values into the
  // JavaScript bundle sent to the browser, and SUPABASE_SERVICE_ROLE_KEY is a
  // server-only secret. Server code reads it from .env.local at runtime
  // (lib/supabase/admin.ts is its only consumer) — it must never be listed
  // here or prefixed with NEXT_PUBLIC_.
};

export default nextConfig;
