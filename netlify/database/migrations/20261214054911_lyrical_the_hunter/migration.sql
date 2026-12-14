CREATE TABLE "item_maturity" (
	"item_id" text PRIMARY KEY,
	"maturity" integer NOT NULL,
	"owner_plan_id" text,
	CONSTRAINT "item_maturity_range" CHECK ("maturity" BETWEEN 0 AND 100)
);
