ALTER TABLE "public_items" ADD COLUMN "shared_uid" text;--> statement-breakpoint
ALTER TABLE "public_items" ADD COLUMN "shared_revision" integer;--> statement-breakpoint
ALTER TABLE "public_items" ADD COLUMN "shared_hash" text;--> statement-breakpoint
CREATE UNIQUE INDEX "public_items_store_shared_uid_unique" ON "public_items" ("store_id","shared_uid");