import Image from 'next/image';
import Link from 'next/link';
import {
  BarChart3,
  CheckCircle2,
  Lock,
  MapPin,
  Package,
  ShieldCheck,
  Users,
} from 'lucide-react';
import { HeroSlider } from '@/components/hero-slider';
import { RcaLogo } from '@/components/shared/rca-logo';
import { ButtonLink } from '@/components/ui/button';
import {
  APP_SHORT_NAME,
  ORGANISATION_LOCATION,
  ORGANISATION_NAME,
  ORGANISATION_TAGLINE,
} from '@rca/shared';

export const metadata = {
  title: 'Rwanda Cricket Association',
  description:
    'Official internal management platform of the Rwanda Cricket Association, Gahanga Cricket Stadium, Kigali.',
  robots: { index: false, follow: false },
};

const HERO_FEATURES = [
  { icon: Users, label: 'Efficient Management' },
  { icon: CheckCircle2, label: 'Smart Tasks' },
  { icon: Package, label: 'Inventory Control' },
  { icon: BarChart3, label: 'Insightful Reports' },
];

const DEPARTMENTS = [
  {
    name: 'Operations',
    image: '/images/team-women.jpg',
    body: 'Day-to-day coordination of RCA activities and task delivery.',
  },
  {
    name: 'Grounds & Facilities',
    image: '/images/landing-stadium.jpg',
    body: 'Pitch preparation, stadium upkeep and facility maintenance.',
  },
  {
    name: 'Events & Marketing',
    image: '/images/celebration.jpg',
    body: 'Tournaments, community programmes and communications.',
  },
  {
    name: 'Finance & Administration',
    image: '/images/flag-officials.jpg',
    body: 'Administration, records and office services.',
  },
  {
    name: 'Cricket Development',
    image: '/images/news-training.jpg',
    body: 'Coaching, talent development and grassroots cricket.',
  },
];

const GALLERY = [
  { src: '/images/hero-stadium.jpg', label: 'Gahanga Pavilion' },
  { src: '/images/celebration.jpg', label: 'Matchday' },
  { src: '/images/team-women.jpg', label: 'Women’s Team' },
  { src: '/images/login-team.jpg', label: 'National Team' },
  { src: '/images/news-training.jpg', label: 'Training' },
  { src: '/images/promo-pavilion.jpg', label: 'The Outfield' },
];

const MARQUEE_ITEMS = [
  'Manage',
  'Organise',
  'Grow',
  'Together for a stronger cricket in Rwanda',
  'Gahanga Cricket Stadium — Kigali',
  'Play. Develop. Excel.',
];

const CAPABILITIES = [
  {
    icon: Users,
    tile: 'bg-blue-600',
    title: 'Staff & departments',
    body: 'A single, accurate directory of people, roles and departmental structure.',
  },
  {
    icon: CheckCircle2,
    tile: 'bg-cricket-600',
    title: 'Task assignment & tracking',
    body: 'Assign work, track progress from draft to completion, and keep a full history.',
  },
  {
    icon: Package,
    tile: 'bg-purple-600',
    title: 'Inventory control',
    body: 'Equipment records with traceable stock movements, approvals and low-stock alerts.',
  },
  {
    icon: BarChart3,
    tile: 'bg-amber-500',
    title: 'Operational reporting',
    body: 'Reliable reports on staff, tasks, stock movements and maintenance activity.',
  },
];

export default function LandingPage() {
  return (
    <div className="flex min-h-screen flex-col bg-background text-foreground">
      {/* Header */}
      <header className="sticky top-0 z-40 border-b border-border bg-surface/95 backdrop-blur">
        <div className="mx-auto flex h-16 max-w-7xl items-center justify-between px-4 sm:px-6">
          <Link href="#top" className="focus-ring flex items-center gap-3 rounded-md">
            <RcaLogo tone="onLight" className="shrink-0" />
            <span className="leading-tight">
              <span className="block text-sm font-semibold">{ORGANISATION_NAME}</span>
              <span className="block text-xs text-muted-foreground">{ORGANISATION_TAGLINE}</span>
            </span>
          </Link>

          <nav className="hidden items-center gap-7 text-sm md:flex" aria-label="Primary">
            <a href="#top" className="focus-ring rounded font-semibold text-primary underline underline-offset-8">
              Home
            </a>
            <a href="#capabilities" className="focus-ring rounded text-muted-foreground transition-colors hover:text-foreground">
              About
            </a>
            <a href="#departments" className="focus-ring rounded text-muted-foreground transition-colors hover:text-foreground">
              Departments
            </a>
            <Link href="/login" className="focus-ring rounded text-muted-foreground transition-colors hover:text-foreground">
              Portal
            </Link>
            <a href="#contact" className="focus-ring rounded text-muted-foreground transition-colors hover:text-foreground">
              Contact
            </a>
          </nav>

          <ButtonLink href="/login">
            <Lock className="h-4 w-4" aria-hidden />
            Staff login
          </ButtonLink>
        </div>
      </header>

      <main className="flex-1">
        {/* Hero with photo slider + staff-login CTA (form lives only on /login) */}
        <section id="top" className="relative overflow-hidden bg-primary-950 text-white">
          <HeroSlider
            images={[
              '/images/landing-stadium.jpg',
              '/images/celebration.jpg',
              '/images/team-women.jpg',
              '/images/hero-stadium.jpg',
              '/images/flag-officials.jpg',
              '/images/slider-batsman.jpg',
              '/images/login-team.jpg',
              '/images/slider-coaching.jpg',
              '/images/promo-pavilion.jpg',
              '/images/news-training.jpg',
            ]}
          />
          <div
            aria-hidden="true"
            className="absolute inset-0 bg-gradient-to-r from-primary-950/85 via-primary-950/55 to-primary-950/20"
          />
          <div
            aria-hidden="true"
            className="absolute inset-x-0 bottom-0 h-28 bg-gradient-to-t from-primary-950/70 to-transparent"
          />
          {/* Rwanda flag ribbon (decorative, echoes the template hero) */}
          <svg
            viewBox="0 0 560 120"
            preserveAspectRatio="none"
            aria-hidden="true"
            className="pointer-events-none absolute bottom-0 left-0 h-24 w-[560px] max-w-[80%]"
          >
            <path d="M0 66C120 18 280 104 560 36v84H0Z" fill="#00A1DE" opacity="0.9" />
            <circle cx="70" cy="80" r="15" fill="#FAD165" />
            <g stroke="#FAD165" strokeWidth="3" strokeLinecap="round">
              <line x1="92" y1="80" x2="100" y2="80" />
              <line x1="85.6" y1="95.6" x2="91.2" y2="101.2" />
              <line x1="70" y1="102" x2="70" y2="110" />
              <line x1="54.4" y1="95.6" x2="48.8" y2="101.2" />
              <line x1="48" y1="80" x2="40" y2="80" />
              <line x1="54.4" y1="64.4" x2="48.8" y2="58.8" />
              <line x1="70" y1="58" x2="70" y2="50" />
              <line x1="85.6" y1="64.4" x2="91.2" y2="58.8" />
            </g>
            <path d="M0 86C140 42 300 114 560 60v60H0Z" fill="#FAD165" opacity="0.95" />
            <path d="M0 102C160 68 320 118 560 82v38H0Z" fill="#20603D" />
          </svg>

          <div className="relative mx-auto max-w-7xl px-4 py-16 sm:px-6 lg:py-24">
            <div className="animate-fade-up max-w-3xl">
              <p className="inline-flex items-center gap-2 rounded-full border border-white/25 bg-white/10 px-3 py-1 text-xs font-medium backdrop-blur">
                <MapPin className="h-3.5 w-3.5 text-cricket-300" aria-hidden />
                {ORGANISATION_LOCATION} — Kigali
              </p>
              <h1 className="mt-6 text-5xl font-extrabold leading-none tracking-tight sm:text-6xl">
                {APP_SHORT_NAME}
                <span className="mt-3 block text-3xl font-bold italic sm:text-4xl">
                  Manage. Organise. <span className="text-cricket-300">Grow.</span>
                </span>
              </h1>
              <p className="mt-4 text-lg font-semibold">
                Together for a stronger cricket in Rwanda
              </p>
              <p className="mt-3 max-w-xl text-base leading-relaxed text-primary-100">
                A modern platform to manage our people, tasks, inventory, facilities and
                reports at Gahanga Cricket Stadium — one secure system for the whole
                association.
              </p>

              <div className="mt-10 grid max-w-xl grid-cols-4 gap-4">
                {HERO_FEATURES.map((feature) => {
                  const Icon = feature.icon;
                  return (
                    <div key={feature.label} className="flex flex-col items-center text-center">
                      <span className="flex h-12 w-12 items-center justify-center rounded-full border border-white/20 bg-primary-900/80 text-cricket-300 shadow-lg backdrop-blur">
                        <Icon className="h-5 w-5" aria-hidden />
                      </span>
                      <span className="mt-2 text-xs font-medium leading-snug text-primary-100">
                        {feature.label}
                      </span>
                    </div>
                  );
                })}
              </div>
            </div>

          </div>
        </section>

        {/* Motto marquee */}
        <div className="overflow-hidden bg-cricket-700 py-3 text-white" aria-hidden="true">
          <div className="animate-marquee flex w-max items-center whitespace-nowrap">
            {[0, 1].map((copy) => (
              <span key={copy} className="flex items-center gap-8 pr-8">
                {MARQUEE_ITEMS.map((item) => (
                  <span
                    key={item}
                    className="flex items-center gap-8 text-sm font-semibold uppercase tracking-widest"
                  >
                    {item}
                    <span className="h-1.5 w-1.5 rounded-full bg-amber-400" />
                  </span>
                ))}
              </span>
            ))}
          </div>
        </div>

        {/* Capabilities */}
        <section id="capabilities" className="mx-auto max-w-7xl px-4 py-16 sm:px-6">
          <h2 className="text-center text-2xl font-semibold">One platform for daily operations</h2>
          <p className="mx-auto mt-2 max-w-2xl text-center text-sm text-muted-foreground">
            Access is restricted to authorised members of the association. Everything you can see
            is limited by your role.
          </p>

          <div className="mt-10 grid gap-6 sm:grid-cols-2 lg:grid-cols-4">
            {CAPABILITIES.map((item) => {
              const Icon = item.icon;
              return (
                <div
                  key={item.title}
                  className="rounded-2xl border border-border bg-surface p-6 shadow-sm transition-shadow hover:shadow-md"
                >
                  <span
                    className={`inline-flex h-11 w-11 items-center justify-center rounded-xl text-white ${item.tile}`}
                  >
                    <Icon className="h-5 w-5" aria-hidden />
                  </span>
                  <h3 className="mt-4 text-base font-semibold">{item.title}</h3>
                  <p className="mt-1 text-sm leading-relaxed text-muted-foreground">{item.body}</p>
                </div>
              );
            })}
          </div>
        </section>

        {/* Departments showcase */}
        <section id="departments" className="mx-auto max-w-7xl px-4 py-16 sm:px-6">
          <h2 className="text-center text-2xl font-semibold">Our Departments</h2>
          <p className="mx-auto mt-2 max-w-2xl text-center text-sm text-muted-foreground">
            One association, five teams — each with its own people, tasks and
            responsibilities, coordinated through this platform.
          </p>
          <div className="mt-10 grid gap-6 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-5">
            {DEPARTMENTS.map((dept) => (
              <Link
                key={dept.name}
                href="/login"
                className="focus-ring group overflow-hidden rounded-2xl border border-border bg-surface shadow-sm transition-all hover:-translate-y-1 hover:shadow-md"
              >
                <span className="relative block h-40 overflow-hidden">
                  <Image
                    src={dept.image}
                    alt=""
                    fill
                    sizes="(min-width: 1280px) 20vw, (min-width: 1024px) 33vw, (min-width: 640px) 50vw, 100vw"
                    className="object-cover transition-transform duration-500 group-hover:scale-105"
                  />
                </span>
                <span className="block p-5">
                  <span className="block text-base font-semibold">{dept.name}</span>
                  <span className="mt-1 block text-sm leading-relaxed text-muted-foreground">
                    {dept.body}
                  </span>
                  <span className="mt-3 block text-xs font-medium text-primary group-hover:underline">
                    Portal access →
                  </span>
                </span>
              </Link>
            ))}
          </div>
        </section>

        {/* Promo band */}
        <section className="mx-auto max-w-7xl px-4 pb-16 sm:px-6">
          <div className="relative overflow-hidden rounded-3xl">
            <Image
              src="/images/promo-pavilion.jpg"
              alt="Gahanga Cricket Stadium pavilion and outfield"
              fill
              sizes="100vw"
              className="object-cover"
            />
            <div
              aria-hidden="true"
              className="absolute inset-0 bg-gradient-to-r from-primary-950/85 via-primary-950/50 to-transparent"
            />
            <div className="relative max-w-xl p-8 text-white sm:p-12">
              <p className="text-sm font-bold tracking-widest text-amber-400">RCA</p>
              <h2 className="mt-2 text-3xl font-extrabold italic sm:text-4xl">
                Play. Develop. Excel.
              </h2>
              <p className="mt-3 text-sm leading-relaxed text-primary-100 sm:text-base">
                From grassroots coaching to matchday operations at Gahanga, this
                platform keeps everyone — staff, managers and partners — working
                from the same page.
              </p>
              <ButtonLink href="/login" variant="secondary" className="mt-6">
                About RCA →
              </ButtonLink>
            </div>
          </div>
        </section>

        {/* Gallery */}
        <section className="mx-auto max-w-7xl px-4 pb-16 sm:px-6">
          <h2 className="text-center text-2xl font-semibold">Moments from Gahanga</h2>
          <p className="mx-auto mt-2 max-w-2xl text-center text-sm text-muted-foreground">
            The people and places behind the work — our teams at training, in
            competition and around the stadium.
          </p>
          <div className="mt-10 grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
            {GALLERY.map((photo) => (
              <figure
                key={photo.src}
                className="group relative aspect-[4/3] overflow-hidden rounded-2xl shadow-sm"
              >
                <Image
                  src={photo.src}
                  alt={photo.label}
                  fill
                  sizes="(min-width: 1024px) 33vw, (min-width: 640px) 50vw, 100vw"
                  className="object-cover transition-transform duration-500 group-hover:scale-105"
                />
                <figcaption className="absolute inset-x-0 bottom-0 bg-gradient-to-t from-primary-950/75 to-transparent px-4 pb-3 pt-8 text-sm font-semibold text-white">
                  {photo.label}
                </figcaption>
              </figure>
            ))}
          </div>
        </section>

        {/* About / private system */}
        <section className="bg-surface-raised">
          <div className="mx-auto grid max-w-7xl items-center gap-8 px-4 py-16 sm:px-6 md:grid-cols-2">
            <div className="relative h-64 overflow-hidden rounded-2xl shadow-md md:h-80">
              <Image
                src="/images/flag-officials.jpg"
                alt="Rwanda Cricket Association officials holding the Rwanda flag"
                fill
                sizes="(min-width: 768px) 50vw, 100vw"
                className="object-cover"
              />
            </div>
            <div>
              <span className="inline-flex h-11 w-11 items-center justify-center rounded-xl bg-cricket-50 text-secondary">
                <ShieldCheck className="h-5 w-5" aria-hidden />
              </span>
              <h2 className="mt-4 text-xl font-semibold">A private system</h2>
              <p className="mt-2 max-w-xl text-sm leading-relaxed text-muted-foreground">
                This portal contains internal organisational information. Accounts are issued by the
                association's administrators; there is no public registration. If you believe you
                should have access, contact the {ORGANISATION_NAME} office.
              </p>
              <p className="mt-4 text-sm font-medium italic text-muted-foreground">
                “Together for a stronger cricket in Rwanda.”
              </p>
            </div>
          </div>
        </section>
      </main>

      {/* Footer */}
      <footer id="contact" className="bg-primary-950 text-primary-200">
        <div className="mx-auto grid max-w-7xl gap-8 px-4 py-12 sm:px-6 md:grid-cols-3">
          <div>
            <p className="text-sm font-semibold text-white">{ORGANISATION_NAME}</p>
            <p className="mt-2 text-sm leading-relaxed">
              {ORGANISATION_LOCATION}
              <br />
              Kigali, Rwanda
            </p>
          </div>
          <div>
            <p className="text-sm font-semibold text-white">Portal</p>
            <ul className="mt-2 space-y-1 text-sm">
              <li>
                <Link href="/login" className="focus-ring rounded hover:text-white">
                  Staff login
                </Link>
              </li>
              <li>
                <Link href="/forgot-password" className="focus-ring rounded hover:text-white">
                  Forgot password
                </Link>
              </li>
            </ul>
          </div>
          <div>
            <p className="text-sm font-semibold text-white">About</p>
            <p className="mt-2 text-sm leading-relaxed">
              Together for a stronger cricket in Rwanda.
            </p>
          </div>
        </div>
        <div className="border-t border-primary-900">
          <div className="mx-auto flex max-w-7xl flex-wrap items-center justify-between gap-3 px-4 py-4 text-xs text-primary-400 sm:px-6">
            <p className="flex items-center gap-2">
              <MapPin className="h-3.5 w-3.5" aria-hidden />
              {ORGANISATION_LOCATION}, Kigali — Rwanda
            </p>
            <p className="hidden italic md:block">“Cricket for a stronger Rwanda”</p>
            <p>
              © {new Date().getFullYear()} {ORGANISATION_NAME}. Internal use only.
            </p>
          </div>
        </div>
      </footer>
    </div>
  );
}
