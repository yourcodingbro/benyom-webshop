'use client'

import { ImageOffIcon } from 'lucide-react'
import Image from 'next/image'
import type React from 'react'
import { useState } from 'react'

import { Skeleton } from '@/components/shadcn/skeleton'
import type { BrandingImage } from '@/types/settings'

type LoadState = 'loading' | 'loaded' | 'error'

/**
 * Homepage hero image (Főoldal beállítások → Hero kép). The slot keeps the image's own aspect ratio from the first paint,
 * so nothing shifts: a pulsing skeleton while it loads, then the image, or a static placeholder if the request fails.
 */
export function HeroImage(props: { image: BrandingImage }): React.JSX.Element {
  const { image } = props
  // State is tied to the URL it belongs to, so a new image starts from "loading" without an effect.
  const [status, setStatus] = useState<{ url: string; state: LoadState }>({ url: image.url, state: 'loading' })
  const state: LoadState = status.url === image.url ? status.state : 'loading'
  const width = image.width ?? 1200
  const height = image.height ?? 900

  return (
    <div className="relative overflow-hidden rounded-lg shadow-2xl" style={{ aspectRatio: `${width} / ${height}` }}>
      {state === 'loading' ? <Skeleton className="absolute inset-0 rounded-lg bg-white/15" /> : null}
      {state === 'error' ? (
        <div role={image.alt ? 'img' : undefined} aria-label={image.alt || undefined} aria-hidden={image.alt ? undefined : true} className="absolute inset-0 flex items-center justify-center bg-white/10 text-white/50">
          <ImageOffIcon className="size-10" aria-hidden="true" />
        </div>
      ) : (
        // next/image reports onLoad for an image that was already complete (cached) before hydration too.
        <Image
          key={image.url}
          src={image.url}
          alt={image.alt}
          width={width}
          height={height}
          sizes="(min-width: 1280px) 600px, (min-width: 1024px) 50vw, 100vw"
          priority
          onLoad={() => setStatus({ url: image.url, state: 'loaded' })}
          onError={() => setStatus({ url: image.url, state: 'error' })}
          className={`h-full w-full object-cover transition-opacity duration-300 motion-reduce:transition-none ${state === 'loaded' ? 'opacity-100' : 'opacity-0'}`}
        />
      )}
    </div>
  )
}
