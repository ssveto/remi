/**
 * Headless coverage for the single-player client handler.
 *
 * The handler drives the shared `Remi` engine and pushes results into the Phaser
 * scene. Neither is available headlessly, so `phaser` and the scene managers are
 * stubbed and the scene itself is a hand-rolled fake of `GameSceneInterface`.
 * The event handlers are exercised directly with typed payloads (the same
 * white-box style as multiplayer-handler.test.ts); `setup()` is run for real so
 * the subscription wiring against the live `Remi` instance is covered too.
 */
import {
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  jest,
} from "@jest/globals";

jest.unstable_mockModule("phaser", () => ({
  __esModule: true,
  default: {},
  Scene: class {},
}));

jest.unstable_mockModule("../scenes/managers", () => ({
  __esModule: true,
  HAND_LAYOUT: { ANIMATION_DURATION: 300 },
  AI_TIMING: { TURN_PAUSE: 500, TURN_DURATION: 500 },
}));

let SinglePlayerHandler: typeof import("../scenes/handlers/SinglePlayerHandler").SinglePlayerHandler;
let GameEventType: typeof import("@shared/AI/game-event").GameEventType;
let GamePhase: typeof import("@shared/types/game-state.types").GamePhase;

beforeAll(async () => {
  ({ SinglePlayerHandler } =
    await import("../scenes/handlers/SinglePlayerHandler"));
  ({ GameEventType } = await import("@shared/AI/game-event"));
  ({ GamePhase } = await import("@shared/types/game-state.types"));
});

const card = (id: string) => ({
  id,
  suit: "HEART",
  value: 10,
  isFaceUp: true,
});

function makeHarness() {
  const scene: any = {
    scale: { width: 800, height: 600 },
    add: {},
    tweens: { add: jest.fn() },
    time: { delayedCall: jest.fn() },
    handManager: {
      getHandCards: jest.fn(() => []),
      addCard: jest.fn(),
      setHand: jest.fn(),
      removeCard: jest.fn(() => null),
      removeCardsByIds: jest.fn(() => []),
      updateHandDisplay: jest.fn(),
      updateHandDropZones: jest.fn(),
      getCardFrame: jest.fn(() => 0),
      createCardSprite: jest.fn(() => ({ setVisible: jest.fn() })),
      destroyCardSafely: jest.fn(),
      clearHand: jest.fn(),
    },
    meldManager: {
      initializeForPlayers: jest.fn(),
      createMeldVisual: jest.fn(),
      addCardToMeldVisual: jest.fn(),
      handleJokerReplacement: jest.fn(() => null),
      getMeld: jest.fn(() => null),
      getPlayerMelds: jest.fn(() => []),
      getDisplayedOpponentIndex: jest.fn(() => -1),
      refreshMeldViewIfOpen: jest.fn(),
      clearMeldsAfterIndex: jest.fn(),
      clearAllMelds: jest.fn(),
      hideOpponentMelds: jest.fn(),
      showOpponentMelds: jest.fn(),
    },
    playerIconManager: {
      createIcons: jest.fn(),
      updateAll: jest.fn(),
      updateCardCount: jest.fn(),
      highlightCardCountChange: jest.fn(),
      updateMeldStatus: jest.fn(),
      flashMeldIndicator: jest.fn(),
      setCurrentPlayer: jest.fn(),
      pulseIcon: jest.fn(),
    },
    dragDropManager: { createDiscardDropZone: jest.fn() },
    aiManager: {
      initialize: jest.fn(),
      initializeForPlayers: jest.fn(),
      cancelTurn: jest.fn(),
      runTurn: jest.fn(),
    },
    discardPileSprite: null,
    finishingCardSprite: null,
    isMyTurn: false,
    currentPhase: GamePhase.DRAW,
    setTurnNumber: jest.fn(),
    addRoundScore: jest.fn(),
    setCurrentRound: jest.fn(),
    showFinalResults: jest.fn(),
    showRoundEndBanner: jest.fn(),
    hideRoundEndBanner: jest.fn(),
    triggerVictoryCelebration: jest.fn(),
    updateScoreDisplay: jest.fn(),
    getTotalScores: jest.fn(() => new Map<number | string, number>()),
    showUndoOption: jest.fn(),
    showFinishingCardUndoOption: jest.fn(),
    showMessage: jest.fn(),
    updatePhaseUI: jest.fn(),
    updateMeldUI: jest.fn(),
    createDrawPile: jest.fn(),
    createDiscardPile: jest.fn(),
    createFinishingCardDisplay: jest.fn(),
    destroyDrawPile: jest.fn(),
    destroyDiscardPile: jest.fn(),
    destroyFinishingCard: jest.fn(),
    setIsMyTurn: jest.fn(),
    setCurrentPhase: jest.fn(),
    getTurnNumber: jest.fn(() => 0),
  };

  const handler = new SinglePlayerHandler(scene, {
    numPlayers: 4,
    numRounds: 3,
    layout: {
      DRAW_PILE: { x: 0.2, y: 0.5 },
      DISCARD_PILE: { x: 0.8, y: 0.5 },
      FINISHING_CARD: { x: 0.5, y: 0.3 },
    },
  });

  return { handler, scene };
}

describe("SinglePlayerHandler", () => {
  let h: ReturnType<typeof makeHarness>;

  beforeEach(() => {
    h = makeHarness();
    h.handler.setup();
  });

  describe("setup", () => {
    it("starts the engine and wires the scene", () => {
      expect(h.handler.getLogic()).not.toBeNull();
      expect(h.scene.aiManager.initialize).toHaveBeenCalled();
      expect(h.scene.meldManager.initializeForPlayers).toHaveBeenCalledWith(4);
      expect(h.scene.setIsMyTurn).toHaveBeenCalledWith(true);
      // GAME_STARTED fired during newGame(): the board + hand are built.
      expect(h.scene.createDrawPile).toHaveBeenCalled();
      expect(h.scene.handManager.setHand).toHaveBeenCalled();
      expect(h.scene.playerIconManager.createIcons).toHaveBeenCalled();
    });
  });

  describe("card-draw events", () => {
    it("adds the drawn card to the hand and advances to MELD", () => {
      (h.handler as any).onCardDrawn({
        type: GameEventType.CARD_DRAWN_FROM_DECK,
        timestamp: 0,
        playerIndex: 0,
        card: card("c1"),
        handSize: 15,
      });

      expect(h.scene.handManager.addCard).toHaveBeenCalledWith(
        expect.objectContaining({ id: "c1" }),
        800 * 0.2,
        600 * 0.5,
      );
      expect(h.scene.setCurrentPhase).toHaveBeenCalledWith(GamePhase.MELD);
    });

    it("ignores draws by other players", () => {
      (h.handler as any).onCardDrawn({
        type: GameEventType.CARD_DRAWN_FROM_DECK,
        timestamp: 0,
        playerIndex: 1,
        card: card("c2"),
        handSize: 15,
      });

      expect(h.scene.handManager.addCard).not.toHaveBeenCalled();
    });

    it("hides the finishing-card sprite when the finishing card is drawn", () => {
      h.scene.finishingCardSprite = {
        setVisible: jest.fn(),
        setFrame: jest.fn().mockReturnThis(),
      };

      (h.handler as any).onFinishingCardDrawn({
        type: GameEventType.FINISHING_CARD,
        timestamp: 0,
        playerIndex: 0,
        card: card("f1"),
        handSize: 15,
      });

      expect(h.scene.finishingCardSprite.setVisible).toHaveBeenCalledWith(
        false,
      );
      expect(h.scene.handManager.addCard).toHaveBeenCalled();
    });
  });

  describe("turn + phase events", () => {
    it("mirrors phase changes into the scene", () => {
      (h.handler as any).onPhaseChanged({
        type: GameEventType.PHASE_CHANGED,
        timestamp: 0,
        newPhase: GamePhase.DISCARD,
        currentPlayer: 0,
      });

      expect(h.scene.setCurrentPhase).toHaveBeenCalledWith(GamePhase.DISCARD);
      expect(h.scene.updatePhaseUI).toHaveBeenCalled();
    });

    it("schedules the AI turn for non-human players", () => {
      (h.handler as any).onPlayerTurnStarted({
        type: GameEventType.PLAYER_TURN_STARTED,
        timestamp: 0,
        playerIndex: 2,
        phase: GamePhase.DRAW,
      });

      expect(h.scene.setIsMyTurn).toHaveBeenCalledWith(false);
      expect(h.scene.playerIconManager.pulseIcon).toHaveBeenCalledWith(2);
      expect(h.scene.time.delayedCall).toHaveBeenCalled();
    });
  });

  describe("melds", () => {
    it("renders laid melds and removes the human's cards from hand", () => {
      const meld = [card("m1"), card("m2"), card("m3")];
      (h.handler as any).onMeldsLaidDown({
        type: GameEventType.MELDS_LAID_DOWN,
        timestamp: 0,
        playerIndex: 0,
        melds: [meld],
        meldScore: 30,
        playerHasOpened: true,
      });

      expect(h.scene.meldManager.createMeldVisual).toHaveBeenCalledWith(
        0,
        meld,
        0,
        false,
        expect.any(Map),
      );
      expect(h.scene.handManager.removeCardsByIds).toHaveBeenCalled();
      const ids = h.scene.handManager.removeCardsByIds.mock
        .calls[0][0] as Set<string>;
      expect([...ids].sort()).toEqual(["m1", "m2", "m3"]);
      expect(h.scene.playerIconManager.updateMeldStatus).toHaveBeenCalledWith(
        0,
        true,
      );
    });

    it("bails out of add-to-meld when the target meld is missing", () => {
      const errorSpy = jest
        .spyOn(console, "error")
        .mockImplementation(() => {});
      (h.scene.meldManager.getMeld as jest.Mock).mockReturnValue(null);

      (h.handler as any).onCardAddedToMeld({
        type: GameEventType.CARD_ADDED_TO_MELD,
        timestamp: 0,
        playerIndex: 0,
        card: card("c1"),
        meldIndex: 0,
        meldOwner: 0,
      });

      expect(errorSpy).toHaveBeenCalled();
      errorSpy.mockRestore();
    });
  });

  describe("game over", () => {
    it("scores every player and waits for the next round", () => {
      (h.handler as any).onGameOver({
        type: GameEventType.GAME_OVER,
        timestamp: 0,
        winner: 0,
        scores: [],
        usedFinishingCard: false,
        openedAndFinished: false,
      });

      // 4 players, one round score each.
      expect(h.scene.addRoundScore).toHaveBeenCalledTimes(4);
      expect(h.scene.showRoundEndBanner).toHaveBeenCalled();
      expect(h.scene.time.delayedCall).toHaveBeenCalled();
      expect(h.scene.showFinalResults).not.toHaveBeenCalled();
    });

    it("shows final results when the last round is over", () => {
      (h.handler as any).currentRound = 3; // totalRounds defaults to 3
      (h.scene.getTotalScores as jest.Mock).mockReturnValue(
        new Map([[0, -40]]),
      );

      (h.handler as any).onGameOver({
        type: GameEventType.GAME_OVER,
        timestamp: 0,
        winner: 0,
        scores: [],
        usedFinishingCard: true,
        openedAndFinished: false,
      });

      expect(h.scene.showFinalResults).toHaveBeenCalledWith({
        winner: 0,
        totalScores: new Map([[0, -40]]),
      });
      expect(h.scene.triggerVictoryCelebration).toHaveBeenCalled();
    });
  });

  describe("undo helpers", () => {
    it("reports no undo before any snapshot is taken", () => {
      expect(h.handler.canUndo()).toBe(false);
    });
  });

  describe("destroy", () => {
    it("cancels the AI turn and detaches from the engine", () => {
      h.handler.destroy();
      expect(h.scene.aiManager.cancelTurn).toHaveBeenCalled();
      expect(h.handler.getLogic()).toBeNull();
    });
  });
});
