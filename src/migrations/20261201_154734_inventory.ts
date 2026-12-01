import { MigrateUpArgs, MigrateDownArgs, sql } from '@payloadcms/db-postgres'

export async function up({ db, payload, req }: MigrateUpArgs): Promise<void> {
  await db.execute(sql`
   CREATE TYPE "public"."enum_inventory_movements_action" AS ENUM('receive', 'correction', 'import', 'reserve', 'release', 'fulfil');
  CREATE TYPE "public"."enum_inventory_movements_actor_type" AS ENUM('admin', 'customer', 'system');
  CREATE TYPE "public"."enum_inventory_reservations_status" AS ENUM('active', 'released', 'fulfilled');
  ALTER TYPE "public"."enum_order_events_type" ADD VALUE 'stock_reserved' BEFORE 'imported';
  ALTER TYPE "public"."enum_order_events_type" ADD VALUE 'stock_released' BEFORE 'imported';
  ALTER TYPE "public"."enum_order_events_type" ADD VALUE 'stock_fulfilled' BEFORE 'imported';
  CREATE TABLE "inventory_items" (
  	"id" serial PRIMARY KEY NOT NULL,
  	"sku" varchar NOT NULL,
  	"product_id" varchar,
  	"product_name" varchar,
  	"tracked" boolean DEFAULT true,
  	"physical" numeric DEFAULT 0 NOT NULL,
  	"reserved" numeric DEFAULT 0 NOT NULL,
  	"available" numeric DEFAULT 0 NOT NULL,
  	"updated_at" timestamp(3) with time zone DEFAULT now() NOT NULL,
  	"created_at" timestamp(3) with time zone DEFAULT now() NOT NULL
  );
  
  CREATE TABLE "inventory_movements" (
  	"id" serial PRIMARY KEY NOT NULL,
  	"idempotency_key" varchar NOT NULL,
  	"item_id" integer,
  	"sku" varchar NOT NULL,
  	"action" "enum_inventory_movements_action" NOT NULL,
  	"physical_delta" numeric NOT NULL,
  	"reserved_delta" numeric NOT NULL,
  	"physical_after" numeric NOT NULL,
  	"reserved_after" numeric NOT NULL,
  	"order_id" integer,
  	"order_reference" varchar,
  	"reason" varchar,
  	"actor_type" "enum_inventory_movements_actor_type" NOT NULL,
  	"actor_user_id" integer,
  	"actor_label" varchar NOT NULL,
  	"at" timestamp(3) with time zone NOT NULL,
  	"updated_at" timestamp(3) with time zone DEFAULT now() NOT NULL,
  	"created_at" timestamp(3) with time zone DEFAULT now() NOT NULL
  );
  
  CREATE TABLE "inventory_reservations" (
  	"id" serial PRIMARY KEY NOT NULL,
  	"order_id" integer NOT NULL,
  	"order_reference" varchar NOT NULL,
  	"line_id" varchar NOT NULL,
  	"sku" varchar NOT NULL,
  	"quantity" numeric NOT NULL,
  	"status" "enum_inventory_reservations_status" DEFAULT 'active' NOT NULL,
  	"settled_at" timestamp(3) with time zone,
  	"updated_at" timestamp(3) with time zone DEFAULT now() NOT NULL,
  	"created_at" timestamp(3) with time zone DEFAULT now() NOT NULL
  );
  
  ALTER TABLE "products_variants" ADD COLUMN "track_inventory" boolean DEFAULT false;
  ALTER TABLE "products_variants" ADD COLUMN "allow_preorder_beyond_stock" boolean DEFAULT true;
  ALTER TABLE "_products_v_version_variants" ADD COLUMN "track_inventory" boolean DEFAULT false;
  ALTER TABLE "_products_v_version_variants" ADD COLUMN "allow_preorder_beyond_stock" boolean DEFAULT true;
  ALTER TABLE "payload_locked_documents_rels" ADD COLUMN "inventory_items_id" integer;
  ALTER TABLE "payload_locked_documents_rels" ADD COLUMN "inventory_movements_id" integer;
  ALTER TABLE "payload_locked_documents_rels" ADD COLUMN "inventory_reservations_id" integer;
  ALTER TABLE "inventory_items" ADD CONSTRAINT "inventory_items_product_id_products_id_fk" FOREIGN KEY ("product_id") REFERENCES "public"."products"("id") ON DELETE set null ON UPDATE no action;
  ALTER TABLE "inventory_movements" ADD CONSTRAINT "inventory_movements_item_id_inventory_items_id_fk" FOREIGN KEY ("item_id") REFERENCES "public"."inventory_items"("id") ON DELETE set null ON UPDATE no action;
  ALTER TABLE "inventory_movements" ADD CONSTRAINT "inventory_movements_order_id_orders_id_fk" FOREIGN KEY ("order_id") REFERENCES "public"."orders"("id") ON DELETE set null ON UPDATE no action;
  ALTER TABLE "inventory_movements" ADD CONSTRAINT "inventory_movements_actor_user_id_users_id_fk" FOREIGN KEY ("actor_user_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;
  ALTER TABLE "inventory_reservations" ADD CONSTRAINT "inventory_reservations_order_id_orders_id_fk" FOREIGN KEY ("order_id") REFERENCES "public"."orders"("id") ON DELETE set null ON UPDATE no action;
  CREATE UNIQUE INDEX "inventory_items_sku_idx" ON "inventory_items" USING btree ("sku");
  CREATE INDEX "inventory_items_product_idx" ON "inventory_items" USING btree ("product_id");
  CREATE INDEX "inventory_items_tracked_idx" ON "inventory_items" USING btree ("tracked");
  CREATE INDEX "inventory_items_physical_idx" ON "inventory_items" USING btree ("physical");
  CREATE INDEX "inventory_items_reserved_idx" ON "inventory_items" USING btree ("reserved");
  CREATE INDEX "inventory_items_available_idx" ON "inventory_items" USING btree ("available");
  CREATE INDEX "inventory_items_updated_at_idx" ON "inventory_items" USING btree ("updated_at");
  CREATE INDEX "inventory_items_created_at_idx" ON "inventory_items" USING btree ("created_at");
  CREATE UNIQUE INDEX "inventory_movements_idempotency_key_idx" ON "inventory_movements" USING btree ("idempotency_key");
  CREATE INDEX "inventory_movements_item_idx" ON "inventory_movements" USING btree ("item_id");
  CREATE INDEX "inventory_movements_sku_idx" ON "inventory_movements" USING btree ("sku");
  CREATE INDEX "inventory_movements_action_idx" ON "inventory_movements" USING btree ("action");
  CREATE INDEX "inventory_movements_order_idx" ON "inventory_movements" USING btree ("order_id");
  CREATE INDEX "inventory_movements_order_reference_idx" ON "inventory_movements" USING btree ("order_reference");
  CREATE INDEX "inventory_movements_actor_user_idx" ON "inventory_movements" USING btree ("actor_user_id");
  CREATE INDEX "inventory_movements_at_idx" ON "inventory_movements" USING btree ("at");
  CREATE INDEX "inventory_movements_updated_at_idx" ON "inventory_movements" USING btree ("updated_at");
  CREATE INDEX "inventory_movements_created_at_idx" ON "inventory_movements" USING btree ("created_at");
  CREATE INDEX "inventory_reservations_order_idx" ON "inventory_reservations" USING btree ("order_id");
  CREATE INDEX "inventory_reservations_order_reference_idx" ON "inventory_reservations" USING btree ("order_reference");
  CREATE INDEX "inventory_reservations_sku_idx" ON "inventory_reservations" USING btree ("sku");
  CREATE INDEX "inventory_reservations_status_idx" ON "inventory_reservations" USING btree ("status");
  CREATE INDEX "inventory_reservations_updated_at_idx" ON "inventory_reservations" USING btree ("updated_at");
  CREATE INDEX "inventory_reservations_created_at_idx" ON "inventory_reservations" USING btree ("created_at");
  CREATE UNIQUE INDEX "order_lineId_idx" ON "inventory_reservations" USING btree ("order_id","line_id");
  ALTER TABLE "payload_locked_documents_rels" ADD CONSTRAINT "payload_locked_documents_rels_inventory_items_fk" FOREIGN KEY ("inventory_items_id") REFERENCES "public"."inventory_items"("id") ON DELETE cascade ON UPDATE no action;
  ALTER TABLE "payload_locked_documents_rels" ADD CONSTRAINT "payload_locked_documents_rels_inventory_movements_fk" FOREIGN KEY ("inventory_movements_id") REFERENCES "public"."inventory_movements"("id") ON DELETE cascade ON UPDATE no action;
  ALTER TABLE "payload_locked_documents_rels" ADD CONSTRAINT "payload_locked_documents_rels_inventory_reservations_fk" FOREIGN KEY ("inventory_reservations_id") REFERENCES "public"."inventory_reservations"("id") ON DELETE cascade ON UPDATE no action;
  CREATE INDEX "payload_locked_documents_rels_inventory_items_id_idx" ON "payload_locked_documents_rels" USING btree ("inventory_items_id");
  CREATE INDEX "payload_locked_documents_rels_inventory_movements_id_idx" ON "payload_locked_documents_rels" USING btree ("inventory_movements_id");
  CREATE INDEX "payload_locked_documents_rels_inventory_reservations_id_idx" ON "payload_locked_documents_rels" USING btree ("inventory_reservations_id");`)

  // Stock invariants hold for every client (Payload, SQL console, scripts): whole units, never negative,
  // never more reserved than physically present, and available always physical − reserved. The movement
  // history is append-only at the database level too (like order_events).
  await db.execute(sql`
    ALTER TABLE "inventory_items" ADD CONSTRAINT "inventory_items_stock_check" CHECK (
      "physical" >= 0 AND "reserved" >= 0 AND "reserved" <= "physical" AND "available" = "physical" - "reserved"
      AND "physical" = trunc("physical") AND "reserved" = trunc("reserved")
    );
    ALTER TABLE "inventory_reservations" ADD CONSTRAINT "inventory_reservations_quantity_check" CHECK ("quantity" > 0 AND "quantity" = trunc("quantity"));
    CREATE OR REPLACE FUNCTION inventory_movements_append_only() RETURNS trigger LANGUAGE plpgsql AS $$
    BEGIN
      RAISE EXCEPTION 'A készletmozgások naplója (inventory_movements) csak bővíthető; módosítás és törlés nem engedélyezett.';
    END;
    $$;
    CREATE TRIGGER inventory_movements_append_only
      BEFORE UPDATE OR DELETE ON "inventory_movements"
      FOR EACH ROW EXECUTE FUNCTION inventory_movements_append_only();
  `)
}

export async function down({ db, payload, req }: MigrateDownArgs): Promise<void> {
  await db.execute(sql`
   DROP TRIGGER IF EXISTS inventory_movements_append_only ON "inventory_movements";
  DROP FUNCTION IF EXISTS inventory_movements_append_only();
   ALTER TABLE "inventory_items" DISABLE ROW LEVEL SECURITY;
  ALTER TABLE "inventory_movements" DISABLE ROW LEVEL SECURITY;
  ALTER TABLE "inventory_reservations" DISABLE ROW LEVEL SECURITY;
  DROP TABLE "inventory_items" CASCADE;
  DROP TABLE "inventory_movements" CASCADE;
  DROP TABLE "inventory_reservations" CASCADE;
  ALTER TABLE "payload_locked_documents_rels" DROP CONSTRAINT "payload_locked_documents_rels_inventory_items_fk";
  
  ALTER TABLE "payload_locked_documents_rels" DROP CONSTRAINT "payload_locked_documents_rels_inventory_movements_fk";
  
  ALTER TABLE "payload_locked_documents_rels" DROP CONSTRAINT "payload_locked_documents_rels_inventory_reservations_fk";
  
  ALTER TABLE "order_events" ALTER COLUMN "type" SET DATA TYPE text;
  DROP TYPE "public"."enum_order_events_type";
  CREATE TYPE "public"."enum_order_events_type" AS ENUM('receipt_recorded', 'sale_recorded', 'submitted', 'imported', 'status_changed', 'payment_changed', 'admin_edit', 'note_added', 'price_review_flagged', 'proposal_created', 'proposal_superseded', 'proposal_accepted', 'proposal_rejected', 'proposal_expired', 'proposal_withdrawn', 'cancelled', 'notification_queued', 'notification_skipped', 'notification_submitted', 'notification_failed', 'notification_delivered', 'notification_bounced');
  ALTER TABLE "order_events" ALTER COLUMN "type" SET DATA TYPE "public"."enum_order_events_type" USING "type"::"public"."enum_order_events_type";
  DROP INDEX "payload_locked_documents_rels_inventory_items_id_idx";
  DROP INDEX "payload_locked_documents_rels_inventory_movements_id_idx";
  DROP INDEX "payload_locked_documents_rels_inventory_reservations_id_idx";
  ALTER TABLE "products_variants" DROP COLUMN "track_inventory";
  ALTER TABLE "products_variants" DROP COLUMN "allow_preorder_beyond_stock";
  ALTER TABLE "_products_v_version_variants" DROP COLUMN "track_inventory";
  ALTER TABLE "_products_v_version_variants" DROP COLUMN "allow_preorder_beyond_stock";
  ALTER TABLE "payload_locked_documents_rels" DROP COLUMN "inventory_items_id";
  ALTER TABLE "payload_locked_documents_rels" DROP COLUMN "inventory_movements_id";
  ALTER TABLE "payload_locked_documents_rels" DROP COLUMN "inventory_reservations_id";
  DROP TYPE "public"."enum_inventory_movements_action";
  DROP TYPE "public"."enum_inventory_movements_actor_type";
  DROP TYPE "public"."enum_inventory_reservations_status";`)
}
