import type { CollectionConfig } from 'payload'

import { requireStorage } from '@/collections/hooks/storageHooks'
import { adminOnly, publicRead } from '@/collections/utils/access'
import { NAV_GROUPS } from '@/collections/utils/nav-groups'
import { STOREFRONT_TAGS, storefrontInvalidationHooks, versionUploadedFile } from '@/lib/storefront-cache'

// The hero image is rendered from homepage data (logo/favicon are read per request in the layout).
const invalidateHomepage = storefrontInvalidationHooks(STOREFRONT_TAGS.homepage)

/** Formats a logo may use (shown with <img>-safe rendering on dark backgrounds). */
export const LOGO_MIME_TYPES: readonly string[] = ['image/png', 'image/webp', 'image/jpeg', 'image/avif', 'image/svg+xml']
/** Homepage hero image: raster formats only, so next/image can optimize it. */
export const HERO_IMAGE_MIME_TYPES: readonly string[] = ['image/png', 'image/webp', 'image/jpeg', 'image/avif']
/** Formats browsers accept as a favicon. */
export const FAVICON_MIME_TYPES: readonly string[] = ['image/png', 'image/svg+xml', 'image/x-icon', 'image/vnd.microsoft.icon']

/**
 * Storefront branding images (logo, favicon, homepage hero), uploaded or picked in the store/homepage settings. Stored in the same public
 * bucket under the fixed `branding/` prefix (see payload.config.ts): unlike product media, no brand/category/product
 * path is needed. Deleting a file in use only empties the setting (the storefront falls back to the store name).
 */
export const BrandingAssets: CollectionConfig = {
  slug: 'branding-assets',
  labels: { singular: 'Arculati kép', plural: 'Arculati képek' },
  // No sidebar entry: files are uploaded and chosen from Áruház beállítások → Áruház (Logó, Favicon); Payload's upload
  // and list drawers still open this collection there.
  admin: { useAsTitle: 'alt', group: NAV_GROUPS.SYSTEM, hidden: true, defaultColumns: ['filename', 'alt', 'mimeType'], description: 'Logó, favicon és főoldali hero kép. Az Áruház beállítások Áruház fülén, illetve a Főoldal beállításokban választható ki vagy tölthető fel.' },
  access: { read: publicRead, create: adminOnly, update: adminOnly, delete: adminOnly },
  upload: {
    mimeTypes: [...new Set([...LOGO_MIME_TYPES, ...FAVICON_MIME_TYPES])],
  },
  fields: [{ name: 'alt', label: 'Alternatív szöveg', type: 'text', required: true, admin: { description: 'Logónál ez a képernyőolvasók szövege (pl. az áruház neve).' } }],
  hooks: { beforeValidate: [requireStorage], beforeChange: [versionUploadedFile], afterChange: [invalidateHomepage.afterChange], afterDelete: [invalidateHomepage.afterDelete] },
}
