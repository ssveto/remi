ALTER TABLE "match_participants" ADD COLUMN "elo_delta" integer;--> statement-breakpoint
ALTER TABLE "players" ADD COLUMN "elo" integer DEFAULT 1000 NOT NULL;