CREATE TABLE "match_participants" (
	"match_id" uuid NOT NULL,
	"player_id" uuid,
	"display_name" text NOT NULL,
	"external_player_id" text NOT NULL,
	"final_score" integer NOT NULL,
	"position" integer NOT NULL,
	CONSTRAINT "match_participants_match_id_external_player_id_pk" PRIMARY KEY("match_id","external_player_id")
);
--> statement-breakpoint
CREATE TABLE "matches" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"played_at" timestamp with time zone DEFAULT now() NOT NULL,
	"rounds" integer NOT NULL,
	"winner_id" uuid,
	"winner_display_name" text NOT NULL,
	"game_length_seconds" integer,
	"total_turns" integer,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "players" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"meta_account_id" text NOT NULL,
	"display_name" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "players_meta_account_id_unique" UNIQUE("meta_account_id")
);
--> statement-breakpoint
ALTER TABLE "match_participants" ADD CONSTRAINT "match_participants_match_id_matches_id_fk" FOREIGN KEY ("match_id") REFERENCES "public"."matches"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "match_participants" ADD CONSTRAINT "match_participants_player_id_players_id_fk" FOREIGN KEY ("player_id") REFERENCES "public"."players"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "matches" ADD CONSTRAINT "matches_winner_id_players_id_fk" FOREIGN KEY ("winner_id") REFERENCES "public"."players"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "match_participants_player_id_idx" ON "match_participants" USING btree ("player_id");