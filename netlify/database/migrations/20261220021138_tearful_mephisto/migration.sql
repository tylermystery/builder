CREATE TABLE "store_detail_changes" (
	"id" serial PRIMARY KEY,
	"store_id" text NOT NULL,
	"field_key" text NOT NULL,
	"previous_value" jsonb,
	"new_value" jsonb,
	"changed_by" text NOT NULL,
	"changed_by_name" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE INDEX "store_detail_changes_store_created_idx" ON "store_detail_changes" ("store_id","created_at");