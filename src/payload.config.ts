import { postgresAdapter } from "@payloadcms/db-postgres";
import { s3Storage } from "@payloadcms/storage-s3";
import { hu } from "@payloadcms/translations/languages/hu";
import path from "path";
import { buildConfig, type Plugin } from "payload";
import sharp from "sharp";
import { fileURLToPath } from "url";

import { BrandingAssets } from "./collections/BrandingAssets";
import { Brands } from "./collections/Brands";
import { Categories } from "./collections/Categories";
import { ContactMessages } from "./collections/ContactMessages";
import { EmailEvents } from "./collections/EmailEvents";
import { EmailMessages } from "./collections/EmailMessages";
import { EmailSettings } from "./collections/EmailSettings";
import { Faqs } from "./collections/Faqs";
import { HomepageSettings } from "./collections/HomepageSettings";
import { ImportJobs } from "./collections/ImportJobs";
import { Media } from "./collections/Media";
import { PaymentSettings } from "./collections/PaymentSettings";
import { OrderEvents } from "./collections/OrderEvents";
import { Orders } from "./collections/Orders";
import { PriceChangeProposals } from "./collections/PriceChangeProposals";
import { ProductSlugHistory } from "./collections/ProductSlugHistory";
import { SaleEntries } from "./collections/SaleEntries";
import { logDatabaseError } from "./collections/utils/diagnostics";
import { withReleasingPool } from "./collections/utils/postgres-pool";
import { withCommitInvalidation } from "./lib/storefront-cache";
import { InventoryItems, InventoryMovements, InventoryReservations } from "./collections/Inventory";
import { ProductSlugReservations } from "./collections/ProductSlugReservations";
import { Products } from "./collections/Products";
import { StoreSettings } from "./collections/StoreSettings";
import { Users } from "./collections/Users";
import { getServerEnv, getStorageEnv } from "./config/env";
import { payloadEmailAdapter } from "./lib/payload-email-adapter";

const filename: string = fileURLToPath(import.meta.url);
const dirname: string = path.dirname(filename);

const env = getServerEnv();
const storage = getStorageEnv(env);

/**
 * Migrations and the import script set PAYLOAD_DB_TARGET=migration (see package.json scripts) to use
 * DATABASE_MIGRATION_URL (direct connection or session pooler). The app uses DATABASE_URL (Supabase
 * transaction pooler on Vercel). node-postgres sends unnamed queries, so no prepared statements are
 * kept across pooled transactions.
 */
const useMigrationConnection: boolean =
  process.env.PAYLOAD_DB_TARGET === "migration";
const connectionString: string = useMigrationConnection
  ? (env.DATABASE_MIGRATION_URL ?? env.DATABASE_URL)
  : env.DATABASE_URL;

const plugins: Plugin[] = storage
  ? [
      s3Storage({
        collections: {
          media: {
            prefix: "",
            disablePayloadAccessControl: true,
            generateFileURL: ({
              filename,
              prefix,
            }: {
              filename: string;
              prefix?: string;
            }): string =>
              `${storage.publicBaseUrl}/${prefix ? `${prefix}/` : ""}${filename}`,
          },
          "branding-assets": {
            prefix: "branding",
            disablePayloadAccessControl: true,
            generateFileURL: ({
              filename,
              prefix,
            }: {
              filename: string;
              prefix?: string;
            }): string =>
              `${storage.publicBaseUrl}/${prefix ? `${prefix}/` : ""}${filename}`,
          },
        },
        bucket: storage.bucket,
        config: {
          endpoint: storage.endpoint,
          region: storage.region,
          forcePathStyle: true,
          credentials: {
            accessKeyId: storage.accessKeyId,
            secretAccessKey: storage.secretAccessKey,
          },
        },
      }),
    ]
  : [];

export default buildConfig({
  // Logs the real cause (SQLSTATE, pool timeout) of database failures behind any API error.
  hooks: { afterError: [logDatabaseError] },
  admin: {
    user: Users.slug,
    importMap: { baseDir: path.resolve(dirname) },
    meta: { titleSuffix: " – Webshop admin" },
    components: {
      Nav: "@/components/admin/OrderedNav#OrderedNav",
      views: {
        login: {
          Component: "@/components/admin/AdminLoginView#AdminLoginView",
        },
        changePassword: {
          Component: "@/components/admin/ChangePasswordView#ChangePasswordView",
          path: "/jelszocsere",
        },
      },
      providers: [
        "@/components/admin/MustChangePasswordGate#MustChangePasswordGate",
        "@/components/admin/ClickableListRows#ClickableListRows",
      ],
    },
  },
  i18n: { supportedLanguages: { hu }, fallbackLanguage: "hu" },
  collections: [
    Media,
    BrandingAssets,
    Brands,
    Categories,
    Products,
    InventoryItems,
    InventoryMovements,
    InventoryReservations,
    Orders,
    OrderEvents,
    PriceChangeProposals,
    EmailMessages,
    EmailEvents,
    ContactMessages,
    ProductSlugReservations,
    ProductSlugHistory,
    SaleEntries,
    Users,
    ImportJobs,
    Faqs,
  ],
  globals: [
    StoreSettings,
    HomepageSettings,
    PaymentSettings,
    EmailSettings,
  ],
  secret: env.PAYLOAD_SECRET,
  email: payloadEmailAdapter,
  typescript: { outputFile: path.resolve(dirname, "payload-types.ts") },
  // withReleasingPool: works around the adapter's connection leak (see collections/utils/postgres-pool.ts).
  // withCommitInvalidation: storefront cache tags are revalidated only after the writing transaction commits.
  db: withCommitInvalidation(withReleasingPool(postgresAdapter({
    pool: {
      connectionString,
      max: env.DATABASE_POOL_MAX,
      idleTimeoutMillis: 10_000,
      connectionTimeoutMillis: 10_000,
    },
    migrationDir: path.resolve(dirname, "migrations"),
    // Never auto-push schema changes; every schema change ships as a version-controlled migration.
    push: false,
    // Order, proposal and email state changes run in explicit transactions (see src/dto/payload.ts).
    transactionOptions: { isolationLevel: "read committed" },
  }))),
  sharp,
  plugins,
  upload: { limits: { fileSize: 10_000_000 } },
});
