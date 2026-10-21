// client/__tests__/lobby-roster.test.ts
//
// The waiting-room roster is fed by two payloads of different shapes, and the
// tier badge next to a bot's name depends on the merge keeping what the other
// payload does not know.
import { describe, expect, it } from "@jest/globals";
import { AIDifficulty } from "@shared/index";
import {
  botTierLabel,
  mergeRoster,
  type LobbyPlayerRow,
} from "../lib/lobby-roster";

describe("mergeRoster", () => {
  it("keeps bot identity when a lighter payload arrives", () => {
    // `GAME_STATE_UPDATE` carries `PlayerState`, which has no isBot/isHost/tier.
    const previous: LobbyPlayerRow[] = [
      { id: "human", name: "Ti", isConnected: true, isHost: true },
      {
        id: "bot1",
        name: "Bot 1",
        isConnected: true,
        isBot: true,
        botDifficulty: "EXPERT",
      },
    ];
    const incoming: LobbyPlayerRow[] = [
      { id: "human", name: "Ti", isConnected: true },
      { id: "bot1", name: "Bot 1", isConnected: true },
    ];

    const merged = mergeRoster(previous, incoming);

    expect(merged[0].isHost).toBe(true);
    expect(merged[1].isBot).toBe(true);
    // Without this the badge (and the bot icon) disappeared from the lobby.
    expect(merged[1].botDifficulty).toBe("EXPERT");
  });

  it("lets the newer payload win where it does know", () => {
    const previous: LobbyPlayerRow[] = [
      {
        id: "bot1",
        name: "Bot 1",
        isConnected: true,
        isBot: true,
        botDifficulty: "EASY",
      },
    ];
    const incoming: LobbyPlayerRow[] = [
      {
        id: "bot1",
        name: "Bot 1",
        isConnected: false,
        isBot: true,
        botDifficulty: "HARD",
      },
    ];

    const [row] = mergeRoster(previous, incoming);
    expect(row.isConnected).toBe(false);
    expect(row.botDifficulty).toBe("HARD");
  });

  it("adds players it has not seen before", () => {
    const merged = mergeRoster(
      [],
      [
        {
          id: "bot9",
          name: "Bot 9",
          isConnected: true,
          isBot: true,
          botDifficulty: "MEDIUM",
        },
      ],
    );

    expect(merged).toHaveLength(1);
    expect(merged[0].botDifficulty).toBe("MEDIUM");
  });

  it("drops players who left", () => {
    const merged = mergeRoster(
      [
        { id: "a", name: "A", isConnected: true },
        { id: "b", name: "B", isConnected: true },
      ],
      [{ id: "a", name: "A", isConnected: true }],
    );

    expect(merged.map((row) => row.id)).toEqual(["a"]);
  });

  it("does not mutate its inputs", () => {
    const previous: LobbyPlayerRow[] = [
      { id: "bot1", name: "Bot 1", isConnected: true, isBot: true },
    ];
    const incoming: LobbyPlayerRow[] = [
      { id: "bot1", name: "Bot 1", isConnected: true },
    ];

    mergeRoster(previous, incoming);

    expect(previous[0].botDifficulty).toBeUndefined();
    expect(incoming[0].isBot).toBeUndefined();
  });
});

describe("botTierLabel", () => {
  it("labels a bot with its tier", () => {
    expect(
      botTierLabel({
        id: "b",
        name: "Bot 1",
        isConnected: true,
        isBot: true,
        botDifficulty: "EXPERT",
      }),
    ).toEqual({ text: "Ekspert", difficulty: AIDifficulty.EXPERT });
  });

  it("has no label for a human", () => {
    expect(botTierLabel({ id: "h", name: "Ti", isConnected: true })).toBeNull();
  });

  it("has no label when the tier is unknown", () => {
    expect(
      botTierLabel({ id: "b", name: "Bot", isConnected: true, isBot: true }),
    ).toBeNull();
  });

  it("falls back to the default tier for an unexpected value", () => {
    // The id may come from an older client or a hand-written payload.
    expect(
      botTierLabel({
        id: "b",
        name: "Bot",
        isConnected: true,
        isBot: true,
        botDifficulty: "NIGHTMARE",
      })?.difficulty,
    ).toBe(AIDifficulty.EXPERT);
  });
});
