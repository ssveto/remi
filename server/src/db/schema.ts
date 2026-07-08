import {
  pgTable,
  uuid,
  text,
  integer,
  timestamp,
  primaryKey,
  index,
} from "drizzle-orm/pg-core";

export const players = pgTable("players", {
  id: uuid("id").defaultRandom().primaryKey(),
  metaAccountId: text("meta_account_id").notNull().unique(),
  displayName: text("display_name").notNull(),
  createdAt: timestamp("created_at", { withTimezone: true })
    .defaultNow()
    .notNull(),
});

export const matches = pgTable("matches", {
  id: uuid("id").defaultRandom().primaryKey(),
  playedAt: timestamp("played_at", { withTimezone: true })
    .defaultNow()
    .notNull(),
  rounds: integer("rounds").notNull(),
  winnerId: uuid("winner_id").references(() => players.id, {
    onDelete: "set null",
  }),
  winnerDisplayName: text("winner_display_name").notNull(),
  gameLengthSeconds: integer("game_length_seconds"),
  totalTurns: integer("total_turns"),
  createdAt: timestamp("created_at", { withTimezone: true })
    .defaultNow()
    .notNull(),
});

export const matchParticipants = pgTable(
  "match_participants",
  {
    matchId: uuid("match_id")
      .notNull()
      .references(() => matches.id, { onDelete: "cascade" }),
    playerId: uuid("player_id").references(() => players.id, {
      onDelete: "cascade",
    }),
    displayName: text("display_name").notNull(),
    externalPlayerId: text("external_player_id").notNull(),
    finalScore: integer("final_score").notNull(),
    position: integer("position").notNull(),
  },
  (t) => ({
    pk: primaryKey({ columns: [t.matchId, t.externalPlayerId] }),
    playerIdIdx: index("match_participants_player_id_idx").on(t.playerId),
  }),
);
