'use client';

import { zodResolver } from '@hookform/resolvers/zod';
import {
  AlertTriangle,
  Apple,
  ArrowLeft,
  BarChart3,
  Eye,
  EyeOff,
  Globe,
  Loader2,
  Lock,
  LogIn,
  Mail,
  MapPin,
  ShieldCheck,
  Trophy,
  Users,
} from 'lucide-react';
import Link from 'next/link';
import { useRouter, useSearchParams } from 'next/navigation';
import { useState, Suspense } from 'react';
import { useForm } from 'react-hook-form';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Field } from '@/components/ui/label';
import { createClient } from '@/lib/supabase/client';
import { RcaLogo } from '@/components/shared/rca-logo';
import { HeroSlider } from '@/components/hero-slider';
import { ORGANISATION_NAME } from '@rca/shared';
import { loginSchema, type LoginInput } from '@rca/validation';
import type { Provider } from '@supabase/supabase-js';

const REASON_MESSAGES: Record<string, string> = {
  account_inactive:
    'This account has been deactivated. Please contact an administrator to reactivate it.',
  profile_missing:
    'Your account profile is missing. Please contact an administrator to complete your account setup.',
  session_expired: 'Your session has expired. Please sign in again.',
  oauth_not_configured:
    'Social sign-in is not configured for this project yet. Please sign in with email and password, or ask an administrator to enable it.',
  oauth_redirect_not_allowed:
    'This sign-in redirect URL is not allowed yet. An administrator must add it under Authentication → URL Configuration → Redirect URLs in the Supabase dashboard.',
  oauth_cancelled: 'Sign-in was cancelled. Please try again.',
  oauth_failed:
    'Social sign-in failed. Please try again or sign in with email and password.',
};

const ROLE_TABS = [
  { id: 'staff', label: 'Staff', icon: Users, caption: 'RCA staff sign-in' },
  { id: 'manager', label: 'Manager', icon: ShieldCheck, caption: 'Managers & administrators' },
  { id: 'external', label: 'External User', icon: Globe, caption: 'External users — by invitation' },
] as const;

const LOGIN_HERO_IMAGES = [
  '/images/login-team.jpg',
  '/images/team-women.jpg',
  '/images/hero-stadium.jpg',
  '/images/landing-stadium.jpg',
  '/images/celebration.jpg',
  '/images/flag-officials.jpg',
  '/images/slider-batsman.jpg',
  '/images/slider-coaching.jpg',
  '/images/promo-pavilion.jpg',
  '/images/news-training.jpg',
];

type RoleTabId = (typeof ROLE_TABS)[number]['id'];

/**
 * Ask GoTrue which social providers are enabled *before* redirecting.
 *
 * `GET /auth/v1/settings` is a public endpoint whose `external` map carries
 * an `enabled` flag per provider. Without this check, clicking a disabled
 * provider leaves the user parked on Supabase's raw 400 JSON
 * ("Unsupported provider: provider is not enabled"). Fails open: if the
 * probe cannot run (network/shape), we proceed and let Supabase decide —
 * it must never block sign-in.
 */
let providersProbe: Promise<Record<string, boolean>> | null = null;

function probeEnabledProviders(): Promise<Record<string, boolean>> {
  if (!providersProbe) {
    providersProbe = (async () => {
      const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
      const key = process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY;
      if (!url || !key) return {};

      // A cold connection to the auth host can take >5s (measured live), so
      // allow 12s per attempt and retry once before failing open.
      const attempt = async (): Promise<Record<string, boolean> | null> => {
        const res = await fetch(`${url}/auth/v1/settings`, {
          headers: { apikey: key },
          signal: AbortSignal.timeout(12_000),
        });
        if (!res.ok) return null;
        const data: unknown = await res.json();
        const external = (data as { external?: Record<string, unknown> })?.external;
        if (!external || typeof external !== 'object') return null;
        const map: Record<string, boolean> = {};
        for (const [name, config] of Object.entries(external)) {
          // Observed shape: `name: boolean`. Older/enterprise builds may
          // return `name: { enabled: boolean }` — accept both.
          map[name] =
            typeof config === 'boolean'
              ? config
              : !!(config as { enabled?: boolean } | null)?.enabled;
        }
        return map;
      };

      try {
        return (await attempt()) ?? (await attempt()) ?? {};
      } catch {
        try {
          return (await attempt()) ?? {};
        } catch {
          return {};
        }
      }
    })();
  }
  return providersProbe;
}

function LoginForm() {
  const router = useRouter();
  const searchParams = useSearchParams();
  const reason = searchParams.get('reason');
  const nextPath = searchParams.get('next') ?? '/dashboard';

  const [formError, setFormError] = useState<string | null>(
    reason ? (REASON_MESSAGES[reason] ?? 'Please sign in to continue.') : null,
  );
  const [showPassword, setShowPassword] = useState(false);
  const [roleTab, setRoleTab] = useState<RoleTabId>('staff');
  const [oauthProvider, setOAuthProvider] = useState<Provider | null>(null);

  const activeRole = ROLE_TABS.find((tab) => tab.id === roleTab) ?? ROLE_TABS[0];

  const {
    register,
    handleSubmit,
    formState: { errors, isSubmitting },
  } = useForm<LoginInput>({
    resolver: zodResolver(loginSchema),
    defaultValues: { email: '', password: '' },
  });

  const onSubmit = async (values: LoginInput) => {
    setFormError(null);
    const supabase = createClient();

    const { error } = await supabase.auth.signInWithPassword({
      email: values.email,
      password: values.password,
    });

    if (error) {
      // Deliberately generic: never reveal whether an account exists.
      setFormError(
        error.message === 'Invalid login credentials'
          ? 'Incorrect email or password. Please try again.'
          : error.message,
      );
      return;
    }

    // Record the sign-in attempt in the audit trail (best effort).
    void supabase.rpc('record_auth_event', { p_action: 'login' });

    // Navigate only — do NOT call router.refresh() here: refresh() targets
    // the *current* route and races replace(), which can strand the user
    // back on /login with no explanation when the (authed) layout then
    // redirects an orphan/inactive session to /login?reason=….
    router.replace(nextPath.startsWith('/') ? nextPath : '/dashboard');
  };

  const onOAuth = async (provider: Provider) => {
    setFormError(null);
    setOAuthProvider(provider);

    // Block early with an honest message when the provider is disabled —
    // this avoids the raw JSON error page on supabase.co. An empty map
    // means the probe failed, in which case we fail open.
    const enabled = await probeEnabledProviders();
    if (Object.keys(enabled).length > 0 && enabled[provider] === false) {
      setOAuthProvider(null);
      setFormError(
        REASON_MESSAGES.oauth_not_configured ?? 'Please sign in to continue.',
      );
      return;
    }

    const supabase = createClient();
    const { error } = await supabase.auth.signInWithOAuth({
      provider,
      options: {
        redirectTo: `${window.location.origin}/auth/callback?next=${encodeURIComponent(
          nextPath.startsWith('/') ? nextPath : '/dashboard',
        )}`,
      },
    });
    if (error) {
      setOAuthProvider(null);
      // Only a failure to START the handshake lands here (network/client
      // issue). Provider-not-enabled and redirect-allowlist errors arrive
      // later via /auth/callback and map to their own reason messages.
      setFormError(
        `Could not start social sign-in (${error.message}). Please sign in with email and password.`,
      );
    }
  };

  return (
    <div className="relative flex min-h-screen flex-col overflow-hidden bg-surface">
      <div className="relative grid flex-1 lg:grid-cols-[1.15fr_1fr]">
        <div className="relative min-h-52 overflow-hidden bg-primary-950 lg:min-h-screen">
          <HeroSlider
            images={LOGIN_HERO_IMAGES}
            showControls={false}
            sizes="(min-width: 1024px) 54vw, 100vw"
          />
          <div
            aria-hidden="true"
            className="absolute inset-0 bg-gradient-to-t from-primary-950/85 via-primary-950/25 to-primary-950/10"
          />
          <div className="absolute left-8 top-8 hidden items-center gap-3 text-white lg:flex">
            <RcaLogo tone="onDark" />
            <span className="leading-tight">
              <span className="block font-bold">Rwanda Cricket</span>
              <span className="block text-sm text-primary-100">Association</span>
            </span>
          </div>
          <div className="absolute inset-x-4 bottom-5 flex flex-col items-center text-center text-white lg:hidden">
            <RcaLogo tone="onDark" />
            <p className="mt-2 text-sm font-semibold">{ORGANISATION_NAME}</p>
          </div>
          <div className="absolute inset-x-8 bottom-10 hidden text-white lg:block">
            <h2 className="text-3xl font-extrabold italic leading-tight xl:text-4xl">
              Together for a stronger cricket in{' '}
              <span className="text-amber-400">Rwanda</span>
            </h2>
            <div className="mt-8 flex flex-wrap gap-8">
              {[
                { icon: Users, label: 'Efficient Management' },
                { icon: BarChart3, label: 'Better Performance' },
                { icon: Trophy, label: 'Growing Cricket' },
              ].map((feature) => {
                const Icon = feature.icon;
                return (
                  <div key={feature.label} className="flex items-center gap-2.5">
                    <Icon className="h-6 w-6 text-amber-400" aria-hidden />
                    <span className="text-sm font-medium leading-tight">{feature.label}</span>
                  </div>
                );
              })}
            </div>
          </div>
        </div>

        <div className="flex items-center justify-center px-4 py-8 sm:px-8 lg:py-10">
          <div className="w-full max-w-md rounded-3xl border border-border bg-surface p-6 shadow-2xl sm:p-8 lg:-ml-20">

          <h1 className="text-3xl font-extrabold">Welcome Back!</h1>
          <p className="mt-1 text-sm text-muted-foreground">Sign in to your RCA account</p>

          {/* Role tabs — all roles authenticate the same way; this mirrors
              the template segmented control and sets expectations only. */}
          <div
            className="mt-6 grid grid-cols-3 rounded-full border border-border bg-muted/60 p-1"
            role="tablist"
            aria-label="Account type"
          >
            {ROLE_TABS.map((tab) => {
              const Icon = tab.icon;
              const selected = roleTab === tab.id;
              return (
                <button
                  key={tab.id}
                  type="button"
                  role="tab"
                  aria-selected={selected}
                  onClick={() => setRoleTab(tab.id)}
                  className={`focus-ring flex items-center justify-center gap-1.5 rounded-full px-2 py-2 text-xs font-medium transition-colors sm:text-sm ${
                    selected
                      ? 'bg-primary text-primary-foreground shadow'
                      : 'text-muted-foreground hover:text-foreground'
                  }`}
                >
                  <Icon className="h-4 w-4 shrink-0" aria-hidden />
                  <span className="truncate">{tab.label}</span>
                </button>
              );
            })}
          </div>
          <p className="mt-2 text-xs text-muted-foreground" aria-live="polite">
            {activeRole.caption} · All roles sign in with their RCA account.
          </p>

          {formError && (
            <div
              role="alert"
              className="mt-4 flex items-start gap-2 rounded-md border border-warning-border bg-warning-bg px-3 py-2 text-sm text-warning"
            >
              <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden />
              <span>{formError}</span>
            </div>
          )}

          <form onSubmit={handleSubmit(onSubmit)} noValidate className="mt-5 space-y-4">
            <Field id="email" label="Email address" error={errors.email?.message} required>
              <div className="relative">
                <Mail
                  className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground"
                  aria-hidden
                />
                <Input
                  id="email"
                  type="email"
                  autoComplete="email"
                  placeholder="you@rca.rw"
                  invalid={!!errors.email}
                  className="pl-10"
                  {...register('email')}
                />
              </div>
            </Field>

            <Field id="password" label="Password" error={errors.password?.message} required>
              <div className="relative">
                <Lock
                  className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground"
                  aria-hidden
                />
                <Input
                  id="password"
                  type={showPassword ? 'text' : 'password'}
                  autoComplete="current-password"
                  placeholder="••••••••••"
                  invalid={!!errors.password}
                  className="pl-10 pr-10"
                  {...register('password')}
                />
                <button
                  type="button"
                  onClick={() => setShowPassword((value) => !value)}
                  className="focus-ring absolute right-1 top-1/2 -translate-y-1/2 rounded p-2 text-muted-foreground transition-colors hover:text-foreground"
                  aria-label={showPassword ? 'Hide password' : 'Show password'}
                >
                  {showPassword ? (
                    <EyeOff className="h-4 w-4" aria-hidden />
                  ) : (
                    <Eye className="h-4 w-4" aria-hidden />
                  )}
                </button>
              </div>
            </Field>

            <div className="flex items-center justify-end">
              <Link
                href="/forgot-password"
                className="focus-ring rounded text-sm text-primary hover:underline"
              >
                Forgot password?
              </Link>
            </div>

            <Button type="submit" size="lg" className="w-full" loading={isSubmitting}>
              {!isSubmitting && <LogIn className="h-4 w-4" aria-hidden />}
              Sign In
            </Button>
          </form>

          <div className="my-5 flex items-center gap-3 text-xs text-muted-foreground">
            <span className="h-px flex-1 bg-border" aria-hidden />
            Or continue with
            <span className="h-px flex-1 bg-border" aria-hidden />
          </div>

          <div className="grid grid-cols-3 gap-3">
            <Button
              type="button"
              variant="outline"
              className="h-12"
              aria-label="Continue with Google"
              disabled={oauthProvider !== null}
              loading={oauthProvider === 'google'}
              onClick={() => void onOAuth('google')}
            >
              <span
                aria-hidden="true"
                className="flex h-6 w-6 items-center justify-center text-xl font-extrabold leading-none text-[#4285F4]"
              >
                G
              </span>
            </Button>
            <Button
              type="button"
              variant="outline"
              className="h-12"
              aria-label="Continue with Microsoft"
              disabled={oauthProvider !== null}
              loading={oauthProvider === 'azure'}
              onClick={() => void onOAuth('azure')}
            >
              <svg viewBox="0 0 18 18" className="h-6 w-6" aria-hidden="true">
                <rect x="1" y="1" width="7" height="7" fill="#F25022" />
                <rect x="10" y="1" width="7" height="7" fill="#7FBA00" />
                <rect x="1" y="10" width="7" height="7" fill="#00A4EF" />
                <rect x="10" y="10" width="7" height="7" fill="#FFB900" />
              </svg>
            </Button>
            <Button
              type="button"
              variant="outline"
              className="h-12"
              aria-label="Continue with Apple"
              disabled={oauthProvider !== null}
              loading={oauthProvider === 'apple'}
              onClick={() => void onOAuth('apple')}
            >
              <Apple className="h-6 w-6" aria-hidden />
            </Button>
          </div>

          <p className="mt-5 text-center text-sm text-muted-foreground">
            New to RCA? Accounts are issued by an administrator.
          </p>

          <Link
            href="/"
            className="focus-ring mt-4 flex items-center justify-center gap-1 rounded text-sm text-muted-foreground hover:text-foreground"
          >
            <ArrowLeft className="h-4 w-4" aria-hidden />
            Back to public site
          </Link>
        </div>
      </div>
      </div>
      <footer className="bg-primary-950 text-primary-200">
        <div className="mx-auto flex max-w-7xl flex-wrap items-center justify-between gap-2 px-4 py-3 text-xs sm:px-6">
          <span className="flex items-center gap-1.5">
            <MapPin className="h-3.5 w-3.5" aria-hidden />
            Gahanga Cricket Stadium, Kigali – Rwanda
          </span>
          <span className="hidden italic md:inline">Together for a stronger cricket in Rwanda</span>
          <span>Rwanda Cricket Association © {new Date().getFullYear()}. All rights reserved.</span>
        </div>
      </footer>
    </div>
  );
}

export default function LoginPage() {
  return (
    <Suspense
      fallback={
        <div className="flex min-h-screen items-center justify-center">
          <Loader2 className="h-6 w-6 animate-spin text-muted-foreground" aria-hidden />
          <span className="sr-only">Loading</span>
        </div>
      }
    >
      <LoginForm />
    </Suspense>
  );
}
