// client/scenes/managers/MeldManager.ts
import * as Phaser from "phaser";
import { Card } from "../../lib/card";
import { CardData } from "../../../shared/types/socket-events";
import { DEPTHS, ASSET_KEYS, COLORS } from "../common";
import type { LayoutMetrics } from "../../lib/layout-manager";
import { computeGameLayout, meldWidth } from "./game-layout";
import type { GameLayout, MeldBand } from "./game-layout";
import { planMeldSync } from "./meld-sync";
import { snapPx, snapTweenPosition } from "./hand-layout";
import type { MeldUpdate } from "./meld-sync";

// =============================================================================
// CONSTANTS
// =============================================================================

const SUIT_FRAMES: Record<string, number> = {
  HEART: 26,
  DIAMOND: 13,
  SPADE: 39,
  CLUB: 0,
  JOKER_RED: 52,
  JOKER_BLACK: 53,
};

// =============================================================================
// TYPES
// =============================================================================

export interface PlayerMeld {
  meldIndex: number;
  meldOwner: number;
  cards: Phaser.GameObjects.Image[];
  cardData: Card[];
  position: { x: number; y: number };
  dropZone: Phaser.GameObjects.Zone | null;
  highlight: Phaser.GameObjects.Rectangle | null;
}

export interface MeldManagerConfig {
  isMultiplayer: () => boolean;
  getMyPlayerIndex: () => number;
  getOpponentIndex: (playerIndex: number) => number;
  showMessage: (text: string) => void;
  onDisplayOpponentMelds?: (playerIndex: number | null) => void;
  /** Current layout, read on demand so melds never keep a stale copy. */
  getLayoutMetrics: () => LayoutMetrics;
}

export interface JokerReplacementResult {
  replacedJoker: Card;
  jokerStartPosition: { x: number; y: number };
}

// =============================================================================
// MELD MANAGER
// =============================================================================

/**
 * Manages meld display, drop zones, and opponent meld viewing.
 *
 * Responsibilities:
 * - Creating and managing meld visuals for all players
 * - Creating drop zones for adding cards to melds
 * - Handling opponent meld display (show/hide on demand)
 * - Managing joker replacement visuals
 * - Calculating meld positions
 */
export class MeldManager {
  private scene: Phaser.Scene;

  // Meld state
  private allPlayerMelds: Map<number, PlayerMeld[]> = new Map();

  // Opponent meld viewing
  private displayedOpponentMelds: number | null = null;
  private opponentMeldDisplay: Phaser.GameObjects.Container | null = null;

  // Configuration callbacks
  private config: MeldManagerConfig;

  constructor(scene: Phaser.Scene, config: MeldManagerConfig) {
    this.scene = scene;
    this.config = config;
  }

  /** Current metrics, straight from the scene — never a cached copy. */
  private metrics(): LayoutMetrics {
    return this.config.getLayoutMetrics();
  }

  private layout(): GameLayout {
    return computeGameLayout(this.metrics());
  }

  /** Row band for a player's melds. */
  private bandFor(playerIndex: number): MeldBand {
    const layout = this.layout();
    return this.isMyMeld(playerIndex) ? layout.myMelds : layout.opponentMelds;
  }

  // ===========================================================================
  // PUBLIC API - MELD STATE
  // ===========================================================================

  /**
   * Get all melds for a player
   */
  getPlayerMelds(playerIndex: number): PlayerMeld[] {
    return this.allPlayerMelds.get(playerIndex) || [];
  }

  /**
   * Get a specific meld by owner and index
   */
  getMeld(meldOwner: number, meldIndex: number): PlayerMeld | null {
    const playerMelds = this.allPlayerMelds.get(meldOwner) || [];
    return playerMelds.find((m) => m.meldIndex === meldIndex) ?? null;
  }

  /**
   * Check if a player has any melds
   */
  hasPlayerMelds(playerIndex: number): boolean {
    const melds = this.allPlayerMelds.get(playerIndex);
    return melds !== undefined && melds.length > 0;
  }

  /**
   * Get total meld count for a player
   */
  getMeldCount(playerIndex: number): number {
    return this.getPlayerMelds(playerIndex).length;
  }

  /**
   * Initialize meld storage for players
   */
  initializeForPlayers(numPlayers: number): void {
    this.allPlayerMelds.clear();
    for (let i = 0; i < numPlayers; i++) {
      this.allPlayerMelds.set(i, []);
    }
  }

  // ===========================================================================
  // PUBLIC API - MELD CREATION
  // ===========================================================================

  /**
   * Create visual representation of a meld
   * Only creates permanent visuals for the local player's melds
   */

  public createMeldVisual(
    playerIndex: number,
    cards: Card[],
    meldIndex: number,
    deferLayout = false,
    spriteOverrides?: Map<string, Phaser.GameObjects.Image>,
  ): void {
    const isMe = this.isMyMeld(playerIndex);
    const isViewed = this.displayedOpponentMelds === playerIndex;
    const band = this.bandFor(playerIndex);
    const position = { x: 0, y: 0 };

    const meld: PlayerMeld = {
      meldIndex,
      meldOwner: playerIndex,
      cards: [],
      cardData: [...cards],
      position,
      dropZone: null,
      highlight: null,
    };

    // Create card visuals FOR EVERYONE (not just me)
    cards.forEach((card, cardIndex) => {
      const x = position.x + cardIndex * band.cardStep;
      const y = position.y;

      const override = spriteOverrides?.get(card.id);
      let cardGO: Phaser.GameObjects.Image;
      if (override) {
        this.normalizeAdoptedSprite(override, card, x, y, cardIndex);
        cardGO = override;
      } else {
        cardGO = this.createMeldCardSprite(card, x, y, cardIndex);
      }

      // If it's an opponent meld, hide the card unless it is being viewed
      cardGO.setVisible(isMe || isViewed);

      meld.cards.push(cardGO);
    });

    // Create drop zones
    const { dropZone, highlight } = this.createMeldDropZone(
      position,
      cards.length,
      meldIndex,
      playerIndex,
    );

    // If it's an opponent meld, hide the drop zone unless it is being viewed
    if (!isMe && !isViewed) {
      dropZone.setVisible(false);
      highlight.setVisible(false);
    }

    meld.dropZone = dropZone;
    meld.highlight = highlight;

    // Store meld
    const playerMelds = this.allPlayerMelds.get(playerIndex) || [];
    playerMelds.push(meld);
    this.allPlayerMelds.set(playerIndex, playerMelds);
    // Batch callers reposition once at the end: repositioning after every push
    // makes building M melds O(M^2) in card/drop-zone churn.
    if (!deferLayout) this.repositionMeldsForPlayer(playerIndex);
  }

  private createMeldCardSprite(
    card: Card,
    x: number,
    y: number,
    cardIndex: number,
  ): Phaser.GameObjects.Image {
    return this.scene.add
      .image(x, y, ASSET_KEYS.CARDS, this.getCardFrame(card))
      .setDisplaySize(this.metrics().cardWidth, this.metrics().cardHeight)
      .setDepth(DEPTHS.CARDS + cardIndex)
      .setData("cardId", card.id)
      .setInteractive({ draggable: false });
  }

  /**
   * Normalize a hand sprite adopted into a meld so it matches exactly what
   * createMeldCardSprite would have produced.
   */
  private normalizeAdoptedSprite(
    cardGO: Phaser.GameObjects.Image,
    card: Card,
    x: number,
    y: number,
    cardIndex: number,
  ): void {
    this.scene.tweens.killTweensOf(cardGO);
    cardGO.removeAllListeners();
    cardGO
      .setPosition(snapPx(x), snapPx(y))
      .setOrigin(0.5, 0.5)
      .setDisplaySize(this.metrics().cardWidth, this.metrics().cardHeight)
      .setAlpha(1)
      .setDepth(DEPTHS.CARDS + cardIndex)
      .setData("cardId", card.id)
      .setData("isSelected", false);
    cardGO.clearTint();

    try {
      this.scene.input.setDraggable(cardGO, false);
    } catch (e) {
      // Ignore
    }
  }

  /**
   * Create drop zone for a meld (allows adding cards)
   */
  createMeldDropZone(
    position: { x: number; y: number },
    cardCount: number,
    meldIndex: number,
    playerIndex: number,
  ): {
    dropZone: Phaser.GameObjects.Zone;
    highlight: Phaser.GameObjects.Rectangle;
  } {
    const { cardWidth, cardHeight } = this.metrics();
    const band = this.bandFor(playerIndex);
    const owidth =
      meldWidth(band, cardCount, cardWidth) + band.dropZonePadding * 2;
    const oheight = cardHeight + band.dropZonePadding * 2;

    // Centre of the meld: the cards spread right from `position.x`.
    const centerX = position.x + ((cardCount - 1) * band.cardStep) / 2;

    const highlight = this.scene.add
      .rectangle(centerX, position.y, owidth, oheight)
      .setStrokeStyle(2, COLORS.SUCCESS, 0)
      .setFillStyle(COLORS.SUCCESS, 0)
      .setDepth(DEPTHS.CARDS - 1);

    const dropZone = this.scene.add
      .zone(centerX, position.y, owidth, oheight)
      .setRectangleDropZone(owidth, oheight)
      .setData({
        zoneType: "MELD_TABLE",
        meldIndex,
        playerIndex,
      });

    // Highlight on drag over
    dropZone.on("dragenter", () => {
      highlight.setStrokeStyle(3, COLORS.SUCCESS, 1);
      highlight.setFillStyle(COLORS.SUCCESS, 0.2);
    });

    dropZone.on("dragleave", () => {
      highlight.setStrokeStyle(2, COLORS.SUCCESS, 0);
      highlight.setFillStyle(COLORS.SUCCESS, 0);
    });

    //this.scene.input.enableDebug(dropZone, 0xff0000);

    return { dropZone, highlight };
  }

  updateLayout(): void {
    if (!this.scene?.sys?.displayList) return;
    const playerIndices = Array.from(this.allPlayerMelds.keys());
    playerIndices.forEach((playerIndex) => {
      this.repositionMeldsForPlayer(playerIndex);
    });
  }

  // ===========================================================================
  // PUBLIC API - ADD TO MELD
  // ===========================================================================

  /**
   * Add a card to a meld visual (animate card to meld position)
   */
  public addCardToMeldVisual(
    meld: PlayerMeld,
    cardGO: Phaser.GameObjects.Image,
    card: Card,
    sortedMeldData: Card[],
  ): void {
    // 1. Stop any active tweens (like the drag cursor follow) to prevent fighting
    this.scene.tweens.killTweensOf(cardGO);
    const band = this.bandFor(meld.meldOwner);
    const { cardWidth, cardHeight } = this.metrics();

    // 2. Set the cardId on the new sprite so we can match it
    cardGO.setData("cardId", card.id);

    // 3. Add new sprite to the array
    meld.cards.push(cardGO);

    // 4. Update cardData to match logic's sorted version
    meld.cardData = [...sortedMeldData];

    // 5. Ensure consistent properties (Scale, Origin, Alpha)
    // This fixes the "displayed correctly" issue if hand cards were smaller/larger
    cardGO.setDisplaySize(cardWidth, cardHeight);
    cardGO.setOrigin(0.5, 0.5); // Ensure center origin for consistent alignment
    cardGO.setAlpha(1); // Ensure it's fully visible

    this.repositionMeldsForPlayer(meld.meldOwner, meld.meldIndex);

    // 6. Reposition ALL cards based on sorted order
    sortedMeldData.forEach((cardData, index) => {
      // Snapped to whole pixels so the card stays crisp; the overlap step is a
      // fraction of the safe width, so it never lands on one.
      const finalX = snapPx(meld.position.x + index * band.cardStep);
      const finalY = snapPx(meld.position.y);

      // Find the sprite for this card
      const sprite = meld.cards.find(
        (go) => go.getData("cardId") === cardData.id,
      );

      if (sprite) {
        sprite.clearTint();
        sprite.setData("isSelected", false);

        // Animate to correct sorted position
        this.scene.tweens.add({
          targets: sprite,
          x: finalX,
          y: finalY,
          duration: 150,
          ease: "Back.easeOut",
          onUpdate: () => snapTweenPosition(sprite),
          onComplete: () => {
            sprite.disableInteractive();
            sprite.setDepth(DEPTHS.CARDS + index);
          },
        });
      }
    });
  }

  /**
   * Handle joker replacement - returns the joker that was replaced
   */
  handleJokerReplacement(
    meld: PlayerMeld,
    cardGO: Phaser.GameObjects.Image,
    card: Card,
    replacedJoker: Card,
    sortedMeldData: Card[],
  ): JokerReplacementResult | null {
    const jokerGO = meld.cards.find(
      (go) => go.getData("cardId") === replacedJoker.id,
    );
    const band = this.bandFor(meld.meldOwner);
    const { cardWidth, cardHeight } = this.metrics();

    const jokerPosition = jokerGO
      ? { x: jokerGO.x, y: jokerGO.y }
      : { x: meld.position.x, y: meld.position.y };

    // Set cardId on new sprite
    cardGO.setData("cardId", card.id);
    cardGO.setDisplaySize(cardWidth, cardHeight);
    cardGO.setOrigin(0.5, 0.5);

    // Remove joker sprite from array
    if (jokerGO) {
      const jokerIdx = meld.cards.indexOf(jokerGO);
      if (jokerIdx !== -1) {
        meld.cards.splice(jokerIdx, 1);
      }
      this.destroyCardSafely(jokerGO);
    }

    // Add new card sprite
    meld.cards.push(cardGO);

    // Update cardData to match sorted logic data
    meld.cardData = [...sortedMeldData];
    this.repositionMeldsForPlayer(meld.meldOwner, meld.meldIndex);
    // Reposition ALL cards based on sorted order
    sortedMeldData.forEach((cardData, index) => {
      // Snapped to whole pixels so the card stays crisp; the overlap step is a
      // fraction of the safe width, so it never lands on one.
      const finalX = snapPx(meld.position.x + index * band.cardStep);
      const finalY = snapPx(meld.position.y);

      const sprite = meld.cards.find(
        (go) => go.getData("cardId") === cardData.id,
      );

      if (sprite) {
        this.scene.tweens.add({
          targets: sprite,
          x: finalX,
          y: finalY,
          duration: 300,
          ease: "Back.easeOut",
          onUpdate: () => snapTweenPosition(sprite),
          onComplete: () => {
            sprite.disableInteractive();
          },
        });
        sprite.setDepth(DEPTHS.CARDS + index);
      }
    });

    this.updateMeldDropZone(meld);
    this.config.showMessage("Joker replaced and returned to hand!");

    return {
      replacedJoker,
      jokerStartPosition: jokerPosition,
    };
  }

  // ===========================================================================
  // PUBLIC API - OPPONENT MELD VIEWING
  // ===========================================================================

  /**
   * Toggle viewing of a player's melds
   */
  togglePlayerMelds(
    playerIndex: number,
    getMeldsData: () => Card[][] | CardData[][],
  ): void {
    if (this.displayedOpponentMelds === playerIndex) {
      this.hideOpponentMelds();
    } else {
      this.showOpponentMelds(playerIndex, getMeldsData());
    }
  }

  /**
   * Show an opponent's melds in the display area.
   *
   * This is *only* for other players. The local player's melds are always on
   * screen, so treating "show my own" as a view change would hide whoever is
   * actually being inspected — which is exactly what happened when the caller
   * reported "a player just opened" without excluding the local seat.
   */
  public showOpponentMelds(
    playerIndex: number,
    melds: Card[][] | CardData[][],
  ): void {
    if (this.isMyMeld(playerIndex)) return;

    // 1. Hide all opponent melds/drop-zones first
    this.allPlayerMelds.forEach((playerMelds, pIndex) => {
      if (!this.isMyMeld(pIndex)) {
        playerMelds.forEach((meld) => {
          meld.cards.forEach((c) => c.setVisible(false));
          meld.dropZone?.setVisible(false);
          meld.highlight?.setVisible(false);
        });
      }
    });

    // 2. Show the specific opponent's melds
    const playerMelds = this.allPlayerMelds.get(playerIndex);
    if (playerMelds) {
      playerMelds.forEach((meld) => {
        meld.cards.forEach((c) => c.setVisible(true));
        meld.dropZone?.setVisible(true);
        meld.highlight?.setVisible(true);
      });
    }

    this.displayedOpponentMelds = playerIndex;
    this.config.onDisplayOpponentMelds?.(playerIndex);

    // Clean up the old display container if it exists to avoid conflicts
    if (this.opponentMeldDisplay) {
      this.opponentMeldDisplay.destroy();
      this.opponentMeldDisplay = null;
    }
  }

  /**
   * Hide opponent meld display
   */
  public hideOpponentMelds(): void {
    this.displayedOpponentMelds = null;
    this.config.onDisplayOpponentMelds?.(null);

    this.allPlayerMelds.forEach((playerMelds, pIndex) => {
      if (!this.isMyMeld(pIndex)) {
        playerMelds.forEach((meld) => {
          meld.cards.forEach((c) => c.setVisible(false));
          meld.dropZone?.setVisible(false);
          meld.highlight?.setVisible(false);
        });
      }
    });

    // Clean up old container
    if (this.opponentMeldDisplay) {
      this.opponentMeldDisplay.destroy();
      this.opponentMeldDisplay = null;
    }
  }

  /**
   * Refresh currently displayed opponent melds (call when melds update)
   */
  refreshMeldViewIfOpen(
    getMeldsData: (playerIndex: number) => Card[][] | CardData[][],
  ): void {
    if (this.displayedOpponentMelds !== null) {
      const playerIndex = this.displayedOpponentMelds;
      this.showOpponentMelds(playerIndex, getMeldsData(playerIndex));
    }
  }

  /**
   * Check if opponent melds are currently displayed
   */
  isOpponentMeldsDisplayed(): boolean {
    return this.displayedOpponentMelds !== null;
  }

  /**
   * Get currently displayed opponent index
   */
  getDisplayedOpponentIndex(): number | null {
    return this.displayedOpponentMelds;
  }

  // ===========================================================================
  // PUBLIC API - SERVER SYNC (Multiplayer)
  // ===========================================================================

  /**
   * Reconcile meld visuals with a full server snapshot.
   *
   * Unchanged melds keep their sprites; only cards that actually appeared or
   * disappeared are created or destroyed.
   */
  updateFromServerState(
    players: Array<{ id: string; melds: CardData[][] }>,
    myPlayerId: string,
    convertCards: (cards: CardData[]) => Card[],
  ): void {
    // Drop player slots that no longer exist on the table.
    Array.from(this.allPlayerMelds.keys())
      .filter((playerIndex) => playerIndex >= players.length)
      .forEach((playerIndex) => {
        this.clearPlayerMelds(playerIndex);
        this.allPlayerMelds.delete(playerIndex);
      });

    players.forEach((player, playerIndex) => {
      this.syncPlayerMelds(
        playerIndex,
        player.melds.map((meld) => convertCards(meld)),
      );
    });
  }

  /**
   * Reconcile the melds of a single player.
   *
   * Used by the delta path: a mid-turn patch only changes the acting player's
   * melds, so other players' sprites must not be touched.
   */
  updatePlayerFromServerState(
    playerIndex: number,
    melds: CardData[][],
    convertCards: (cards: CardData[]) => Card[],
  ): void {
    this.syncPlayerMelds(
      playerIndex,
      melds.map((meld) => convertCards(meld)),
    );
  }

  private syncPlayerMelds(playerIndex: number, desiredMelds: Card[][]): void {
    const existing = this.allPlayerMelds.get(playerIndex) ?? [];
    const plan = planMeldSync(
      existing.map((meld) => ({
        cardIds: meld.cards.map((cardGO) => cardGO.getData("cardId") as string),
      })),
      desiredMelds,
    );

    plan.update.forEach((update) => {
      const meld = existing[update.meldIndex];
      if (meld) this.applyMeldUpdate(meld, update);
    });
    plan.remove.forEach((meldIndex) => {
      const meld = existing[meldIndex];
      if (meld) this.destroyMeld(meld);
    });
    plan.create.forEach((created) => {
      this.createMeldVisual(
        playerIndex,
        created.cards,
        created.meldIndex,
        true,
      );
    });

    const melds = this.allPlayerMelds.get(playerIndex) ?? [];
    this.allPlayerMelds.set(playerIndex, melds.slice(0, desiredMelds.length));
    this.repositionMeldsForPlayer(playerIndex);
  }

  private applyMeldUpdate(meld: PlayerMeld, update: MeldUpdate): void {
    const spritesById = new Map<string, Phaser.GameObjects.Image>();
    meld.cards.forEach((cardGO) =>
      spritesById.set(cardGO.getData("cardId") as string, cardGO),
    );

    update.removeCardIds.forEach((cardId) => {
      const cardGO = spritesById.get(cardId);
      if (!cardGO) return;
      spritesById.delete(cardId);
      this.destroyCardSafely(cardGO);
    });

    update.addCards.forEach((card, cardIndex) => {
      spritesById.set(
        card.id,
        this.createMeldCardSprite(
          card,
          meld.position.x,
          meld.position.y,
          cardIndex,
        ),
      );
    });

    meld.cards = update.desiredCards
      .map((card) => spritesById.get(card.id))
      .filter((cardGO): cardGO is Phaser.GameObjects.Image => !!cardGO);
    meld.cardData = [...update.desiredCards];
    meld.meldIndex = update.meldIndex;

    const visible =
      this.isMyMeld(meld.meldOwner) ||
      this.displayedOpponentMelds === meld.meldOwner;
    meld.cards.forEach((cardGO) => {
      this.scene.tweens.killTweensOf(cardGO);
      cardGO.setVisible(visible);
    });
    meld.dropZone?.setVisible(visible);
    meld.highlight?.setVisible(visible);
  }

  // ===========================================================================
  // PUBLIC API - CLEANUP
  // ===========================================================================

  /**
   * Clear all melds for a specific player
   */
  clearPlayerMelds(playerIndex: number): void {
    const melds = this.allPlayerMelds.get(playerIndex) || [];
    melds.forEach((meld) => this.destroyMeld(meld));
    this.allPlayerMelds.set(playerIndex, []);
  }

  /**
   * Clear all melds
   */
  clearAllMelds(): void {
    this.allPlayerMelds.forEach((melds) => {
      melds.forEach((meld) => this.destroyMeld(meld));
    });
    this.allPlayerMelds.clear();
  }

  /**
   * Clear melds created after a snapshot (for undo)
   */
  clearMeldsAfterIndex(playerIndex: number, keepCount: number): void {
    const melds = this.allPlayerMelds.get(playerIndex) || [];
    const meldsToDestroy = melds.slice(keepCount);

    meldsToDestroy.forEach((meld) => this.destroyMeld(meld));

    this.allPlayerMelds.set(playerIndex, melds.slice(0, keepCount));
  }

  private destroyMeld(meld: PlayerMeld): void {
    meld.cards.forEach((cardGO) => this.destroyCardSafely(cardGO));
    meld.dropZone?.destroy();
    meld.highlight?.destroy();
    meld.dropZone = null;
    meld.highlight = null;
  }

  /**
   * Full cleanup
   */
  destroy(): void {
    this.clearAllMelds();
    this.hideOpponentMelds();
  }

  // ===========================================================================
  // PUBLIC API - UTILITIES
  // ===========================================================================

  /**
   * Calculate meld position for a given player
   */
  /**
   * Reposition all melds for a specific player using dynamic widths.
   */
  private repositionMeldsForPlayer(
    playerIndex: number,
    skipCardUpdateForMeldIndex?: number,
  ): void {
    const melds = this.allPlayerMelds.get(playerIndex);
    if (!melds || melds.length === 0) return;

    const { cardWidth } = this.metrics();
    const band = this.bandFor(playerIndex);
    const baseX = band.baseX;
    const baseY = band.baseY;

    let currentX = baseX;
    let currentRow = 0;

    for (let i = 0; i < melds.length; i++) {
      const meld = melds[i];
      const cardCount = meld.cards.length;
      const eachMeldWidth = meldWidth(band, cardCount, cardWidth);

      // wrap to next row if needed
      if (i % band.maxMeldsPerRow === 0 && i !== 0) {
        currentRow++;
        currentX = baseX;
      }

      const newX = currentX;
      const newY = baseY + currentRow * band.rowStep;

      // update meld's stored position and visual elements
      meld.position = { x: newX, y: newY };
      // calculate next X: meld width + base gap + extra if >5 cards
      let gap = band.meldGap;
      if (cardCount > 5) gap += band.extraGap;
      // NEW: skip visual update for the meld being animated by the caller
      if (meld.meldIndex !== skipCardUpdateForMeldIndex) {
        this.updateMeldCardsPositions(meld, cardCount, newX, newY);
      } else {
        // Still update the drop zone at the new position
        this.updateMeldDropZone(meld);
      }
      currentX += eachMeldWidth + gap;
    }
  }

  /**
   * Move cards and update the drop zone for a single meld.
   */
  private updateMeldCardsPositions(
    meld: PlayerMeld,
    cardCount: number,
    baseX: number,
    baseY: number,
  ): void {
    const band = this.bandFor(meld.meldOwner);

    // reposition each card
    meld.cards.forEach((cardGO, idx) => {
      const cardX = snapPx(baseX + idx * band.cardStep);
      const cardY = snapPx(baseY);
      // A sync can land mid-animation; the rebuild path used to destroy the
      // sprite, so make sure a stale tween cannot fight the server position.
      this.scene.tweens.killTweensOf(cardGO);
      cardGO.setPosition(cardX, cardY);
      cardGO.setDepth(DEPTHS.CARDS + idx);
    });

    // update drop zone and highlight in place
    this.updateMeldDropZone(meld);
  }

  /**
   * Get the frame number for a card
   */
  getCardFrame(card: Card | CardData): number {
    if (
      card.value === 14 ||
      card.suit === "JOKER_RED" ||
      card.suit === "JOKER_BLACK"
    ) {
      return card.suit === "JOKER_RED" ? 52 : 53;
    }
    return (SUIT_FRAMES[card.suit] || 0) + card.value - 1;
  }

  // ===========================================================================
  // PRIVATE HELPERS
  // ===========================================================================

  private isMyMeld(playerIndex: number): boolean {
    return this.config.isMultiplayer()
      ? playerIndex === this.config.getMyPlayerIndex()
      : playerIndex === 0;
  }

  private updateMeldDropZone(meld: PlayerMeld): void {
    const cardCount = meld.cards.length;
    if (cardCount === 0) {
      meld.dropZone?.destroy();
      meld.highlight?.destroy();
      meld.dropZone = null;
      meld.highlight = null;
      return;
    }

    // 1. Calculate Center based on Logic (not animation)
    // The first card is at 'meld.position.x'; the cards extend to the right.
    const band = this.bandFor(meld.meldOwner);
    const { cardWidth, cardHeight } = this.metrics();
    const centerX = meld.position.x + ((cardCount - 1) * band.cardStep) / 2;
    const centerY = meld.position.y;

    const contentWidth = meldWidth(band, cardCount, cardWidth);
    const owidth = contentWidth + band.dropZonePadding * 2;
    const oheight = cardHeight + band.dropZonePadding * 2;

    if (!meld.dropZone || !meld.highlight) {
      meld.dropZone?.destroy();
      meld.highlight?.destroy();

      // 2. Create Highlight
      const highlight = this.scene.add
        .rectangle(centerX, centerY, owidth, oheight)
        .setStrokeStyle(2, COLORS.SUCCESS, 0)
        .setFillStyle(COLORS.SUCCESS, 0)
        .setDepth(DEPTHS.CARDS - 1);

      // 3. Create Drop Zone
      const dropZone = this.scene.add
        .zone(centerX, centerY, owidth, oheight)
        .setRectangleDropZone(owidth, oheight)
        .setData({
          zoneType: "MELD_TABLE",
          meldIndex: meld.meldIndex,
          playerIndex: meld.meldOwner,
        });

      // 4. Add Interaction Events
      dropZone.on("dragenter", () => {
        highlight.setStrokeStyle(3, COLORS.SUCCESS, 1);
        highlight.setFillStyle(COLORS.SUCCESS, 0.2);
      });

      dropZone.on("dragleave", () => {
        highlight.setStrokeStyle(2, COLORS.SUCCESS, 0);
        highlight.setFillStyle(COLORS.SUCCESS, 0);
      });

      meld.dropZone = dropZone;
      meld.highlight = highlight;
      return;
    }

    // Update the existing zone and highlight in place.
    meld.dropZone
      .setPosition(centerX, centerY)
      .setSize(owidth, oheight)
      .setRectangleDropZone(owidth, oheight)
      .setData({
        zoneType: "MELD_TABLE",
        meldIndex: meld.meldIndex,
        playerIndex: meld.meldOwner,
      });

    meld.highlight.setPosition(centerX, centerY).setSize(owidth, oheight);
  }

  private destroyCardSafely(cardGO: Phaser.GameObjects.Image): void {
    if (!cardGO || !cardGO.scene) return;

    this.scene.tweens.killTweensOf(cardGO);
    cardGO.removeAllListeners();

    try {
      this.scene.input.setDraggable(cardGO, false);
    } catch (e) {
      // Ignore
    }

    cardGO.destroy();
  }
}
