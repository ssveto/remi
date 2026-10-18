CREATE INDEX "matches_winner_id_idx" ON "matches" USING btree ("winner_id");--> statement-breakpoint
CREATE INDEX "matches_played_at_idx" ON "matches" USING btree ("played_at");--> statement-breakpoint
CREATE INDEX "refresh_tokens_player_id_idx" ON "refresh_tokens" USING btree ("player_id");--> statement-breakpoint
CREATE INDEX "refresh_tokens_expires_at_idx" ON "refresh_tokens" USING btree ("expires_at");