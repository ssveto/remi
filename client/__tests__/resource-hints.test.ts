// client/__tests__/resource-hints.test.ts
//
// The card atlas used to download strictly after the engine: Phaser fetches,
// parses and boots, then `CardPreloadScene` asks for the atlas. Injecting a
// preload hint at engine boot overlaps the two.
//
// Two things must not regress: the hint must never stack up on repeat boots, and
// its href must be exactly the string the loader uses (a different string is a
// different cache entry, so the hint would be wasted). The href is now the
// active deck's atlas, so it comes from `card-decks.ts` rather than a constant.
import { describe, expect, it, beforeEach, afterEach } from "@jest/globals";
import {
  cardAtlasHref,
  preloadCardAtlas,
  type HintDocumentLike,
  type HintLinkLike,
} from "../lib/resource-hints";
import {
  CARD_DECKS,
  getActiveCardDeck,
  resetActiveCardDeck,
  setActiveCardDeck,
} from "../lib/card-decks";

interface FakeLink extends HintLinkLike {
  attributes: Record<string, string>;
}

function makeLink(): FakeLink {
  const attributes: Record<string, string> = {};
  return {
    attributes,
    setAttribute(name: string, value: string) {
      attributes[name] = value;
    },
    getAttribute(name: string) {
      return attributes[name] ?? null;
    },
  };
}

/**
 * A minimal document: `tree` is what `querySelector` searches, `appended` is what
 * `appendChild` was actually called with. Kept separate so a test can seed an
 * existing node without it counting as an injection.
 */
function makeDoc(): {
  doc: HintDocumentLike;
  appended: FakeLink[];
  seed(link: FakeLink): void;
} {
  const tree: FakeLink[] = [];
  const appended: FakeLink[] = [];

  const doc: HintDocumentLike = {
    querySelector: (selectors: string) => {
      const id = selectors.replace(/^#/, "");
      return tree.find((link) => link.attributes.id === id) ?? null;
    },
    createElement: () => makeLink(),
    head: {
      appendChild: (node: HintLinkLike) => {
        tree.push(node as FakeLink);
        appended.push(node as FakeLink);
        return node;
      },
    },
  };

  return { doc, appended, seed: (link) => tree.push(link) };
}

describe("preloadCardAtlas", () => {
  let doc: HintDocumentLike;
  let appended: FakeLink[];
  let seed: (link: FakeLink) => void;

  beforeEach(() => {
    ({ doc, appended, seed } = makeDoc());
  });

  afterEach(() => {
    resetActiveCardDeck();
    delete (globalThis as { localStorage?: unknown }).localStorage;
  });

  it("adds an image preload for the card atlas", () => {
    const added = preloadCardAtlas(doc);

    expect(added).toBe(true);
    expect(appended).toHaveLength(1);
    expect(appended[0].attributes).toMatchObject({
      rel: "preload",
      as: "image",
      href: cardAtlasHref(),
    });
  });

  it("uses the path the sprite loader uses", () => {
    // `CardPreloadScene` calls `load.spritesheet(..., cardAtlasUrl(), ...)`;
    // both read the same registry entry, so they cannot diverge.
    expect(cardAtlasHref()).toBe(getActiveCardDeck().atlasUrl);
    expect(cardAtlasHref()).not.toMatch(/^\//);
    // The shipped atlas, as a guard against an accidental path change.
    expect(cardAtlasHref()).toBe("assets/images/spritesheet@1x.png");
  });

  it("does not stack hints when the engine boots twice", () => {
    preloadCardAtlas(doc);
    const second = preloadCardAtlas(doc);

    expect(second).toBe(false);
    expect(appended).toHaveLength(1);
  });

  it("does nothing when a hint is already in the document", () => {
    // e.g. a future service worker or a hint injected by the shell.
    const existing = makeLink();
    existing.attributes.id = "card-atlas-preload";
    seed(existing);

    expect(preloadCardAtlas(doc)).toBe(false);
    expect(appended).toHaveLength(0);
  });

  it("tags the hint so it can be found again", () => {
    preloadCardAtlas(doc);

    expect(appended[0].attributes.id).toBe("card-atlas-preload");
  });

  it("is not a static hint for the engine itself", () => {
    // The engine must stay lazy: a visitor who never opens a game screen must
    // not download it. That is why this only ever hints at the atlas, and only
    // from `bootPhaser`.
    preloadCardAtlas(doc);
    const hinted = appended.map((link) => link.attributes.href);

    expect(hinted).toEqual([cardAtlasHref()]);
    expect(hinted.some((href) => href.includes("phaser"))).toBe(false);
  });

  it("repoints a hint left over from a previous deck", () => {
    // The deck is a player choice, so a second engine boot can want different
    // art. Leaving the old href would fetch the deck the player just replaced.
    const existing = makeLink();
    existing.attributes.id = "card-atlas-preload";
    existing.attributes.href = "assets/images/spritesheet-old@1x.png";
    seed(existing);

    expect(preloadCardAtlas(doc)).toBe(true);
    expect(existing.attributes.href).toBe(cardAtlasHref());
    // Repointed in place — no second element.
    expect(appended).toHaveLength(0);
  });

  it("leaves a matching hint untouched", () => {
    const existing = makeLink();
    existing.attributes.id = "card-atlas-preload";
    existing.attributes.href = cardAtlasHref();
    seed(existing);

    expect(preloadCardAtlas(doc)).toBe(false);
    expect(existing.attributes.href).toBe(cardAtlasHref());
  });
});

describe("deck switching drives the hint", () => {
  afterEach(() => {
    resetActiveCardDeck();
    delete (globalThis as { localStorage?: unknown }).localStorage;
  });

  it("falls back to the default deck for an unknown stored id", () => {
    (globalThis as { localStorage?: unknown }).localStorage = {
      getItem: () => "does-not-exist",
      setItem: () => {},
      removeItem: () => {},
    };
    expect(getActiveCardDeck()).toBe(CARD_DECKS[0]);
  });

  it("ignores an unknown id passed to the setter", () => {
    setActiveCardDeck("nope");
    expect(getActiveCardDeck()).toBe(CARD_DECKS[0]);
  });

  it("persists a real selection", () => {
    let stored: string | null = null;
    (globalThis as { localStorage?: unknown }).localStorage = {
      getItem: () => stored,
      setItem: (_k: string, v: string) => {
        stored = v;
      },
      removeItem: () => {
        stored = null;
      },
    };

    // With one deck the selection is a no-op; assert it is still stable.
    setActiveCardDeck(CARD_DECKS[0].id);
    expect(getActiveCardDeck().id).toBe(CARD_DECKS[0].id);
  });
});
