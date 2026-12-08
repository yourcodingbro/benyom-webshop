import { MigrateUpArgs, MigrateDownArgs, sql } from '@payloadcms/db-postgres'

export async function up({ db, payload, req }: MigrateUpArgs): Promise<void> {
  await db.execute(sql`
   ALTER TABLE "homepage_settings" ADD COLUMN "hero_image_id" integer;
  ALTER TABLE "homepage_settings" ADD CONSTRAINT "homepage_settings_hero_image_id_branding_assets_id_fk" FOREIGN KEY ("hero_image_id") REFERENCES "public"."branding_assets"("id") ON DELETE set null ON UPDATE no action;
  CREATE INDEX "homepage_settings_hero_image_idx" ON "homepage_settings" USING btree ("hero_image_id");`)
}

export async function down({ db, payload, req }: MigrateDownArgs): Promise<void> {
  await db.execute(sql`
   ALTER TABLE "homepage_settings" DROP CONSTRAINT "homepage_settings_hero_image_id_branding_assets_id_fk";
  
  DROP INDEX "homepage_settings_hero_image_idx";
  ALTER TABLE "homepage_settings" DROP COLUMN "hero_image_id";`)
}
