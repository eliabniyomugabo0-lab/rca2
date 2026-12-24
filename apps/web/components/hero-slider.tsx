'use client';

import Image from 'next/image';
import { useEffect, useState } from 'react';
import { cn } from '@rca/shared';

/**
 * Full-bleed background slider for marketing surfaces (landing hero).
 *
 * Cross-fades through the supplied `/images/...` assets every 6 seconds.
 * Decorative only (`aria-hidden`); the foreground content carries the
 * meaning. Respects the page as-is — no controls by design.
 *
 * Photos render iPhone-style: the full frame is shown uncropped
 * (`object-contain`, natural aspect ratio) over a blurred, scaled copy of
 * the same photo filling the frame edges — instead of cover-cropping
 * portrait/square phone photos into a wide banner and losing their sides.
 */
export function HeroSlider({
  images,
  showControls = true,
  intervalMs = 6000,
  sizes = '100vw',
}: {
  images: string[];
  showControls?: boolean;
  intervalMs?: number;
  sizes?: string;
}) {
  const [index, setIndex] = useState(0);

  useEffect(() => {
    if (images.length < 2 || window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;
    const timer = setInterval(() => {
      // Don't rotate (repaint full-screen photos) while the tab is hidden.
      if (document.hidden) return;
      setIndex((current) => (current + 1) % images.length);
    }, intervalMs);
    return () => clearInterval(timer);
  }, [images.length, intervalMs]);

  return (
    <div className="absolute inset-0 overflow-hidden" aria-hidden="true">
      {images.map((src, i) => (
        <div
          key={src}
          className={cn(
            'absolute inset-0 transition-opacity duration-[1600ms] ease-in-out',
            i === index ? 'opacity-100' : 'opacity-0',
          )}
        >
          {/* Blurred fill: same photo scaled to cover so no frame edges show. */}
          <Image
            src={src}
            alt=""
            fill
            sizes={sizes}
            className="scale-110 object-cover blur-md brightness-[0.55]"
          />
          {/* Foreground: the whole photo, natural aspect, never cropped. */}
          <Image
            src={src}
            alt=""
            fill
            preload={i === 0}
            fetchPriority={i === 0 ? 'high' : 'low'}
            sizes={sizes}
            className="object-contain"
          />
        </div>
      ))}
      {showControls && images.length > 1 && (
        <div className="absolute bottom-4 left-1/2 z-20 flex -translate-x-1/2 gap-1.5 rounded-full bg-primary-950/35 px-2 py-0.5 backdrop-blur-sm">
          {images.map((src, i) => (
            <button
              key={src}
              type="button"
              onClick={() => setIndex(i)}
              aria-label={`Show photo ${i + 1}`}
              aria-current={i === index || undefined}
              className={cn(
                'flex items-center justify-center',
                images.length > 6 ? 'h-7 w-7' : 'h-11 w-11',
              )}
            >
              <span
                aria-hidden="true"
                className={cn(
                  'h-2 rounded-full transition-all duration-300',
                  i === index ? 'w-6 bg-white' : 'w-2 bg-white/40 hover:bg-white/70',
                )}
              />
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
