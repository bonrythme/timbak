ALTER TABLE "ai_usage" ADD COLUMN "pages" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "ai_usage" ADD CONSTRAINT "ai_usage_pages" CHECK ("ai_usage"."pages" >= 0);