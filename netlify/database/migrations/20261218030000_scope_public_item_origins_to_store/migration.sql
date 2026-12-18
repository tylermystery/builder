CREATE UNIQUE INDEX "public_items_store_origin_unique"
  ON "public_items" ("store_id", "origin_session_id", "origin_item_id");
--> statement-breakpoint
DROP INDEX "public_items_origin_unique";
