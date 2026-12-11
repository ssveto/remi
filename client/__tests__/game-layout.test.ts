// client/__tests__/game-layout.test.ts
//
// The scene geometry is shared by the hand, the melds, the meld button and the
// piles. These pin the relationships that used to be maintained by hand (and
// silently drifted): one card size everywhere, the hand inside the safe zone,
// and the hand clear of the meld button.
import { afterEach, beforeEach, describe, expect, it } from "@jest/globals";
import { LayoutManager } from "../lib/layout-manager";
import {
  computeGameLayout,
  MAX_REACHABLE_MELDS,
  meldRowWidth,
  MELD_LAYOUT,
} from "../scenes/managers/game-layout";

const g = globalThis as unknown as {
  window?: unknown;
  navigator?: unknown;
  CSS?: unknown;
};
const original = {
  window: g.window,
  navigator: g.navigator,
  CSS: g.CSS,
};

function installBrowserGlobals(userAgent: string): void {
  g.window = {};
  g.navigator = { userAgent, maxTouchPoints: 0 };
  g.CSS = { supports: () => false };
}

const IPHONE =
  "Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) " +
  "AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1";

/** The scene always lays out in this fixed design space. */
function layoutFor(userAgent: string) {
  installBrowserGlobals(userAgent);
  const metrics = new LayoutManager(1920, 1080).getMetrics();
  return { metrics, layout: computeGameLayout(metrics) };
}

describe("computeGameLayout", () => {
  beforeEach(() => installBrowserGlobals("Mozilla/5.0 (X11; Linux x86_64)"));

  afterEach(() => {
    g.window = original.window;
    g.navigator = original.navigator;
    g.CSS = original.CSS;
  });

  it("uses one card size for hand, melds, piles and the finishing card", () => {
    const { metrics, layout } = layoutFor(IPHONE);

    // Regression: melds used to read a stale placeholder (the raw 110x156
    // raster) while the hand and piles used the scaled metric, so meld cards
    // rendered smaller than everything else.
    expect(layout.card.width).toBe(metrics.cardWidth);
    expect(layout.card.height).toBe(metrics.cardHeight);
    expect(layout.card.width).toBe(116);
    expect(layout.card.height).toBe(164);

    // A meld card is drawn at exactly this size; there is no per-element size.
    expect(layout.myMelds.cardStep).toBeLessThan(layout.card.width);
  });

  it("keeps the hand inside the safe zone on touch", () => {
    const { metrics, layout } = layoutFor(IPHONE);

    expect(layout.hand.top).toBeGreaterThan(metrics.safeZone.top);
    expect(layout.hand.bottom).toBe(metrics.safeZone.bottom);
    expect(layout.hand.top + layout.hand.height).toBeLessThanOrEqual(
      metrics.safeZone.bottom,
    );
  });

  it("leaves a gap between hand cards", () => {
    const { layout } = layoutFor(IPHONE);

    expect(layout.hand.step).toBeGreaterThan(layout.card.width);
    expect(layout.hand.step - layout.card.width).toBe(layout.hand.gap);
  });

  it("keeps the meld button clear of the hand", () => {
    const { layout } = layoutFor(IPHONE);

    // A selected card lifts 10px, so the hand top must clear the button by it.
    expect(layout.meldButton.bottom).toBeLessThanOrEqual(layout.hand.top);
    expect(layout.hand.top - layout.meldButton.bottom).toBeGreaterThanOrEqual(
      10,
    );
  });

  it("places the local meld band above the hand", () => {
    const { layout } = layoutFor(IPHONE);

    // Cards in a meld are centred on baseY.
    const bandBottom = layout.myMelds.baseY + layout.card.height / 2;
    expect(layout.myMelds.baseY).toBeLessThan(layout.hand.top);
    // One row of melds must not reach into the hand.
    expect(bandBottom).toBeLessThanOrEqual(layout.hand.top);
  });

  it("places opponent melds above the piles", () => {
    const { layout } = layoutFor(IPHONE);

    const bandBottom = layout.opponentMelds.baseY + layout.card.height / 2;
    const pileTop = layout.drawPile.y - layout.card.height / 2;
    expect(bandBottom).toBeLessThanOrEqual(pileTop);
  });

  it("fits a full row of five 5-card melds inside the safe zone", () => {
    const { metrics, layout } = layoutFor(IPHONE);

    const start = layout.myMelds.baseX - layout.card.width / 2;
    const end =
      layout.myMelds.baseX +
      meldRowWidth(layout.myMelds, 5, 5, layout.card.width) -
      layout.card.width / 2;

    expect(start).toBeGreaterThanOrEqual(metrics.safeZone.left);
    expect(end).toBeLessThanOrEqual(metrics.safeZone.right);
  });

  it("never needs a second meld row", () => {
    // A hand never grows across turns (draw one, discard one; melding only
    // removes cards), so every meld a player can ever lay comes out of one hand:
    // floor((15 - 1) / 3) = 4 melds. That must stay inside a single row, which
    // is why the row-wrapping branch cannot render on top of the hand.
    expect(MAX_REACHABLE_MELDS).toBe(4);
    expect(MAX_REACHABLE_MELDS).toBeLessThanOrEqual(
      MELD_LAYOUT.MAX_MELDS_PER_ROW,
    );

    // And that many 3-card melds fit on one row inside the safe zone.
    const { metrics, layout } = layoutFor(IPHONE);
    const end =
      layout.myMelds.baseX +
      meldRowWidth(layout.myMelds, MAX_REACHABLE_MELDS, 3, layout.card.width) -
      layout.card.width / 2;
    expect(end).toBeLessThanOrEqual(metrics.safeZone.right);
  });

  it("derives the same meld geometry the manager uses", () => {
    const { metrics, layout } = layoutFor(IPHONE);

    expect(layout.myMelds.baseX).toBe(
      metrics.safeZone.left + metrics.safeZone.width * MELD_LAYOUT.START_X,
    );
    expect(layout.myMelds.cardStep).toBe(
      metrics.safeZone.width * MELD_LAYOUT.CARD_OVERLAP,
    );
    expect(layout.opponentMelds.baseY).toBe(
      metrics.safeZone.top +
        metrics.safeZone.height * MELD_LAYOUT.OPPONENT_ROW_Y,
    );
  });

  it("keeps hand, melds, meld button, and icons clear on varied screens", () => {
    const cases: Array<[string, number, number]> = [
      [IPHONE, 844, 390],
      [IPHONE, 844, 310],
      [IPHONE, 1024, 768],
      ["Mozilla/5.0 (X11; Linux x86_64)", 1920, 1080],
    ];
    for (const [ua, w, h] of cases) {
      installBrowserGlobals(ua);
      const ds = Math.max(w / 1920, h / 1080);
      const metrics = new LayoutManager(w, h, ds).getMetrics();
      const layout = computeGameLayout(metrics);

      expect(layout.hand.top).toBeGreaterThan(metrics.safeZone.top);
      expect(layout.hand.bottom).toBeLessThanOrEqual(metrics.safeZone.bottom);
      expect(layout.hand.top - 10).toBeGreaterThan(layout.meldButton.bottom);
      expect(layout.myMelds.baseY + layout.card.height / 2).toBeLessThanOrEqual(
        layout.hand.top,
      );
      expect(
        layout.opponentMelds.baseY - layout.card.height / 2,
      ).toBeGreaterThanOrEqual(metrics.visibleArea.top);
    }
  });
});
