DROP INDEX "match_participants_player_id_idx";--> statement-breakpoint
CREATE INDEX "match_participants_player_match_idx" ON "match_participants" USING btree ("player_id","match_id");--> statement-breakpoint
CREATE INDEX "match_participants_match_bot_idx" ON "match_participants" USING btree ("match_id","is_bot");--> statement-breakpoint
CREATE INDEX "players_elo_idx" ON "players" USING btree ("elo");