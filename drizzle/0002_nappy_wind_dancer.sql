CREATE TABLE "social_channels" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"platform" text NOT NULL,
	"external_account_id" text NOT NULL,
	"client_id" uuid,
	"display_name" text NOT NULL,
	"handle" text,
	"avatar_url" text,
	"followers_count" bigint DEFAULT 0 NOT NULL,
	"total_views_count" bigint DEFAULT 0 NOT NULL,
	"media_count" integer DEFAULT 0 NOT NULL,
	"encrypted_access_token" text NOT NULL,
	"encrypted_refresh_token" text,
	"token_expires_at" timestamp with time zone,
	"status" text DEFAULT 'connected' NOT NULL,
	"metadata_json" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"connected_by" uuid,
	"last_synced_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "social_posts" ADD COLUMN "channel_id" uuid;--> statement-breakpoint
ALTER TABLE "social_posts" ADD COLUMN "tags_json" jsonb DEFAULT '[]'::jsonb NOT NULL;--> statement-breakpoint
ALTER TABLE "social_posts" ADD COLUMN "privacy_status" text DEFAULT 'public' NOT NULL;--> statement-breakpoint
ALTER TABLE "social_posts" ADD COLUMN "share_to_feed" boolean DEFAULT true NOT NULL;--> statement-breakpoint
ALTER TABLE "social_posts" ADD COLUMN "media_url" text;--> statement-breakpoint
ALTER TABLE "social_posts" ADD COLUMN "scheduled_for" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "social_posts" ADD COLUMN "reach_count" bigint DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "social_channels" ADD CONSTRAINT "social_channels_client_id_clients_id_fk" FOREIGN KEY ("client_id") REFERENCES "public"."clients"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "social_channels" ADD CONSTRAINT "social_channels_connected_by_team_members_id_fk" FOREIGN KEY ("connected_by") REFERENCES "public"."team_members"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "social_channels_platform_account_idx" ON "social_channels" USING btree ("platform","external_account_id");--> statement-breakpoint
CREATE INDEX "social_channels_client_id_idx" ON "social_channels" USING btree ("client_id");--> statement-breakpoint
ALTER TABLE "social_posts" ADD CONSTRAINT "social_posts_channel_id_social_channels_id_fk" FOREIGN KEY ("channel_id") REFERENCES "public"."social_channels"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "social_posts_channel_status_idx" ON "social_posts" USING btree ("channel_id","status");--> statement-breakpoint
CREATE INDEX "social_posts_status_scheduled_idx" ON "social_posts" USING btree ("status","scheduled_for");