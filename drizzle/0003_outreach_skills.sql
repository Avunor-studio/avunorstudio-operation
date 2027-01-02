CREATE TABLE IF NOT EXISTS "outreach_skills" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"slug" text NOT NULL UNIQUE,
	"name" text NOT NULL,
	"segment" text DEFAULT 'local_business' NOT NULL,
	"channel" text DEFAULT 'multi' NOT NULL,
	"description" text,
	"system_prompt" text DEFAULT '' NOT NULL,
	"sequence_steps_json" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"portfolio_links_json" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"is_system" boolean DEFAULT false NOT NULL,
	"is_active" boolean DEFAULT true NOT NULL,
	"created_by" uuid REFERENCES "public"."team_members"("id") ON DELETE set null ON UPDATE no action,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "outreach_skills_segment_active_idx" ON "outreach_skills" USING btree ("segment","is_active");
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "outreach_campaigns" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"name" text NOT NULL,
	"skill_id" uuid REFERENCES "public"."outreach_skills"("id") ON DELETE set null ON UPDATE no action,
	"segment" text DEFAULT 'local_business' NOT NULL,
	"status" text DEFAULT 'draft' NOT NULL,
	"send_mode" text DEFAULT 'approval_required' NOT NULL,
	"from_name" text,
	"from_email" text,
	"reply_to_email" text,
	"daily_limit" integer DEFAULT 25 NOT NULL,
	"send_window_start_hour" integer DEFAULT 9 NOT NULL,
	"send_window_end_hour" integer DEFAULT 19 NOT NULL,
	"timezone" text DEFAULT 'Asia/Kolkata' NOT NULL,
	"created_by" uuid REFERENCES "public"."team_members"("id") ON DELETE set null ON UPDATE no action,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "outreach_campaigns_status_idx" ON "outreach_campaigns" USING btree ("status");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "outreach_campaigns_skill_id_idx" ON "outreach_campaigns" USING btree ("skill_id");
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "outreach_leads" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"campaign_id" uuid REFERENCES "public"."outreach_campaigns"("id") ON DELETE set null ON UPDATE no action,
	"company_name" text NOT NULL,
	"contact_name" text,
	"contact_title" text,
	"email" text,
	"phone" text,
	"website_url" text,
	"instagram_handle" text,
	"linkedin_url" text,
	"city" text,
	"country" text,
	"segment" text DEFAULT 'local_business' NOT NULL,
	"source" text DEFAULT 'manual' NOT NULL,
	"stage" text DEFAULT 'new' NOT NULL,
	"audit_summary_json" jsonb,
	"ai_score" integer DEFAULT 0 NOT NULL,
	"notes" text,
	"last_reply_text" text,
	"last_reply_intent" text,
	"converted_client_id" uuid REFERENCES "public"."clients"("id") ON DELETE set null ON UPDATE no action,
	"external_sellbird_id" text,
	"created_by" uuid REFERENCES "public"."team_members"("id") ON DELETE set null ON UPDATE no action,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "outreach_leads_campaign_id_idx" ON "outreach_leads" USING btree ("campaign_id");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "outreach_leads_stage_idx" ON "outreach_leads" USING btree ("stage");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "outreach_leads_segment_idx" ON "outreach_leads" USING btree ("segment");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "outreach_leads_email_idx" ON "outreach_leads" USING btree ("email");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "outreach_leads_website_url_idx" ON "outreach_leads" USING btree ("website_url");
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "outreach_messages" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"lead_id" uuid NOT NULL REFERENCES "public"."outreach_leads"("id") ON DELETE cascade ON UPDATE no action,
	"campaign_id" uuid REFERENCES "public"."outreach_campaigns"("id") ON DELETE set null ON UPDATE no action,
	"skill_id" uuid REFERENCES "public"."outreach_skills"("id") ON DELETE set null ON UPDATE no action,
	"step_number" integer DEFAULT 1 NOT NULL,
	"channel" text DEFAULT 'email' NOT NULL,
	"subject" text,
	"body_text" text NOT NULL,
	"body_html" text,
	"status" text DEFAULT 'draft' NOT NULL,
	"scheduled_for" timestamp with time zone,
	"sent_at" timestamp with time zone,
	"provider" text DEFAULT 'resend',
	"provider_message_id" text,
	"unsubscribe_token" text,
	"error_message" text,
	"created_by" uuid REFERENCES "public"."team_members"("id") ON DELETE set null ON UPDATE no action,
	"approved_by" uuid REFERENCES "public"."team_members"("id") ON DELETE set null ON UPDATE no action,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "outreach_messages_lead_step_idx" ON "outreach_messages" USING btree ("lead_id","step_number");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "outreach_messages_status_scheduled_idx" ON "outreach_messages" USING btree ("status","scheduled_for");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "outreach_messages_campaign_status_idx" ON "outreach_messages" USING btree ("campaign_id","status");
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "outreach_messages_unsubscribe_token_idx" ON "outreach_messages" USING btree ("unsubscribe_token");
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "outreach_suppressions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"email" text UNIQUE,
	"domain" text,
	"reason" text DEFAULT 'unsubscribed' NOT NULL,
	"notes" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "outreach_suppressions_domain_idx" ON "outreach_suppressions" USING btree ("domain");
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "outreach_discovery_runs" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"query" text NOT NULL,
	"location" text,
	"segment" text DEFAULT 'local_business' NOT NULL,
	"source" text NOT NULL,
	"results_found" integer DEFAULT 0 NOT NULL,
	"leads_imported" integer DEFAULT 0 NOT NULL,
	"created_by" uuid REFERENCES "public"."team_members"("id") ON DELETE set null ON UPDATE no action,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "outreach_discovery_runs_created_at_idx" ON "outreach_discovery_runs" USING btree ("created_at");
