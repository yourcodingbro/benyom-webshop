import { MigrateUpArgs, MigrateDownArgs, sql } from '@payloadcms/db-postgres'

export async function up({ db, payload, req }: MigrateUpArgs): Promise<void> {
  await db.execute(sql`
   CREATE TYPE "public"."enum_store_settings_default_product_sort" AS ENUM('featured', 'price_asc', 'price_desc', 'name_asc', 'newest');
  ALTER TABLE "store_settings" ADD COLUMN "default_product_sort" "enum_store_settings_default_product_sort" DEFAULT 'featured';`)
}

export async function down({ db, payload, req }: MigrateDownArgs): Promise<void> {
  await db.execute(sql`
   ALTER TABLE "store_settings" DROP COLUMN "default_product_sort";
  DROP TYPE "public"."enum_store_settings_default_product_sort";`)
}
