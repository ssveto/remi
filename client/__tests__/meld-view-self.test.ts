// client/__tests__/meld-view-self.test.ts
//
// "Show opponent melds" must never be aimed at the local player.
//
// Laying your own melds used to switch the view to yourself: the delta handler
// reported "a player just opened" for every seat, so `showOpponentMelds(me)`
// hid whoever was actually being watched and moved the indicator onto your own
// icon. The player then had to click the opponent again.
import { beforeAll, describe, expect, it, jest } from "@jest/globals";

jest.unstable_mockModule("phaser", () => ({
  __esModule: true,
  default: {},
  Math: { Distance: { Between: () => 0 } },
}));

let MeldManager: typeof import("../scenes/managers/MeldManager").MeldManager;

beforeAll(async () => {
  ({ MeldManager } = await import("../scenes/managers/MeldManager"));
});

/** A manager with just the state `showOpponentMelds` touches. */
function makeManager(overrides: { isMultiplayer?: boolean } = {}) {
  const manager: any = Object.create(MeldManager.prototype);
  manager.scene = { scale: { width: 1000, height: 800 } };
  manager.config = {
    isMultiplayer: () => overrides.isMultiplayer ?? true,
    getMyPlayerIndex: () => 0,
    getOpponentIndex: (idx: number) => idx,
    showMessage: jest.fn(),
    onDisplayOpponentMelds: jest.fn(),
  };
  manager.displayedOpponentMelds = null;
  manager.opponentMeldDisplay = null;
  manager.allPlayerMelds = new Map();
  return manager;
}

function meldCard(id: string) {
  return { setVisible: jest.fn(), setPosition: jest.fn() };
}

describe("MeldManager.showOpponentMelds", () => {
  it("ignores the local player's seat", () => {
    const manager = makeManager();

    manager.showOpponentMelds(0, []);

    // Nothing switched: the indicator is untouched and no view was claimed.
    expect(manager.displayedOpponentMelds).toBeNull();
    expect(manager.config.onDisplayOpponentMelds).not.toHaveBeenCalled();
  });

  it("does not hide the opponent currently being viewed", () => {
    const manager = makeManager();
    // Player 2 is being inspected.
    const viewedCards = [meldCard("a"), meldCard("b")];
    manager.allPlayerMelds.set(2, [
      {
        meldIndex: 0,
        meldOwner: 2,
        cards: viewedCards,
        cardData: [],
        position: { x: 0, y: 0 },
        dropZone: null,
        highlight: null,
      },
    ]);
    manager.displayedOpponentMelds = 2;

    // The local player lays melds, which used to arrive as "show seat 0".
    manager.showOpponentMelds(0, []);

    expect(manager.displayedOpponentMelds).toBe(2);
    expect(viewedCards[0].setVisible).not.toHaveBeenCalledWith(false);
  });

  it("does nothing at all when the player clicks their own icon", () => {
    // The click path is `togglePlayerMelds(myIndex)`. Your melds are always
    // visible, so there is nothing to toggle and no message to show.
    const manager = makeManager();
    manager.allPlayerMelds.set(0, []);
    manager.allPlayerMelds.set(1, []);
    manager.displayedOpponentMelds = 1;

    manager.togglePlayerMelds(0, () => []);

    expect(manager.displayedOpponentMelds).toBe(1);
    expect(manager.config.onDisplayOpponentMelds).not.toHaveBeenCalled();
  });

  it("still switches between real opponents", () => {
    const manager = makeManager();
    manager.allPlayerMelds.set(1, []);
    manager.allPlayerMelds.set(2, []);

    manager.showOpponentMelds(1, []);
    expect(manager.displayedOpponentMelds).toBe(1);

    manager.showOpponentMelds(2, []);
    expect(manager.displayedOpponentMelds).toBe(2);
    expect(manager.config.onDisplayOpponentMelds).toHaveBeenLastCalledWith(2);
  });
});
