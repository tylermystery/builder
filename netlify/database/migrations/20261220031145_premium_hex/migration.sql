CREATE TABLE "email_sign_in_requests" (
	"id" serial PRIMARY KEY,
	"channel_id" text NOT NULL,
	"email" text NOT NULL,
	"token_hash" text NOT NULL,
	"code_hash" text NOT NULL,
	"poll_key_hash" text NOT NULL,
	"code_attempts" integer DEFAULT 0 NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"confirmed_at" timestamp with time zone,
	"delivered_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX "email_sign_in_requests_channel_unique" ON "email_sign_in_requests" ("channel_id");--> statement-breakpoint
CREATE UNIQUE INDEX "email_sign_in_requests_token_unique" ON "email_sign_in_requests" ("token_hash");--> statement-breakpoint
CREATE INDEX "email_sign_in_requests_email_created_idx" ON "email_sign_in_requests" ("email","created_at");