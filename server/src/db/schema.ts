import {
  pgTable,
  uuid,
  text,
  integer,
  timestamp,
  primaryKey,
  index,
  uniqueIndex,
  boolean,
  date,
} from "drizzle-orm/pg-core";

export const players = pgTable(
  "players",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    metaAccountId: text("meta_account_id").notNull().unique(),
    displayName: text("display_name").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
    chatWheelMessages: text("chat_wheel_messages").array().default([]),
    // Visual preferences chosen in the Tema popup. Stored as the id the client
    // uses, rather than an index, so adding or reordering themes cannot silently
    // change what a player sees. Null means "never chosen"; the client then
    // falls back to its local choice or a random theme.
    themeId: text("theme_id"),
    cardDeckId: text("card_deck_id"),
    cardBackId: text("card_back_id"),
    avatarUrl: text("avatar_url"),
    elo: integer("elo").notNull().default(1000),
    // Daily-visit streak. The day is a calendar label in the app timezone
    // (DAILY_RESET_TIMEZONE), not an instant; see db/streak.ts.
    streak: integer("streak").notNull().default(0),
    longestStreak: integer("longest_streak").notNull().default(0),
    lastSeenDay: date("last_seen_day"),
  },
  (t) => ({
    // The ELO leaderboard orders by elo DESC; without this it sorts the whole table.
    eloIdx: index("players_elo_idx").on(t.elo),
  }),
);

export const accounts = pgTable(
  "accounts",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    playerId: uuid("player_id")
      .notNull()
      .references(() => players.id, { onDelete: "cascade" }),
    provider: text("provider").notNull(),
    providerAccountId: text("provider_account_id").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (t) => ({
    providerAccountUnique: uniqueIndex("accounts_provider_account_unique").on(
      t.provider,
      t.providerAccountId,
    ),
  }),
);

export const matches = pgTable(
  "matches",
  {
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
  },
  (t) => ({
    // Player stats filter `WHERE winner_id = ?`; history/leaderboards order by played_at.
    winnerIdIdx: index("matches_winner_id_idx").on(t.winnerId),
    playedAtIdx: index("matches_played_at_idx").on(t.playedAt),
  }),
);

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
    isBot: boolean("is_bot").notNull().default(false),
    eloDelta: integer("elo_delta"),
  },
  (t) => ({
    pk: primaryKey({ columns: [t.matchId, t.externalPlayerId] }),
    // Covers "this player's matches" and lets history fetch match_id without a
    // heap lookup.
    playerMatchIdx: index("match_participants_player_match_idx").on(
      t.playerId,
      t.matchId,
    ),
    // Leaderboard qualification counts filter `match_id = ? AND is_bot = false`;
    // the PK leads on match_id but forces a heap read for is_bot.
    matchBotIdx: index("match_participants_match_bot_idx").on(
      t.matchId,
      t.isBot,
    ),
  }),
);

export const refreshTokens = pgTable(
  "refresh_tokens",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    playerId: uuid("player_id")
      .notNull()
      .references(() => players.id, { onDelete: "cascade" }),
    tokenHash: text("token_hash").notNull().unique(),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    revoked: boolean("revoked").notNull().default(false),
    createdAt: timestamp("created_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (t) => ({
    playerIdIdx: index("refresh_tokens_player_id_idx").on(t.playerId),
    expiresAtIdx: index("refresh_tokens_expires_at_idx").on(t.expiresAt),
  }),
);
