// client/lib/resource-hints.ts
//
// Starts the card atlas downloading while the engine is still on the wire.
//
// The atlas used to be strictly serialized behind the engine: Phaser downloads,
// parses, boots, and only then does `CardPreloadScene` ask for ~211 KB of card
// art. On a slow link that is 258 KB of engine followed by 211 KB of atlas, with
// no overlap. Injecting a preload hint at engine boot makes both downloads run
// in parallel.
//
// Deliberately *not* a hint in `index.html`. The menu, setup, lobby and settings
// are all DOM plus a Canvas 2D backdrop, and a visitor who never opens a game
// screen should never fetch the engine or its art (see the note above
// `startEngine` in `main.ts`). A static preload would also compete with the
// fonts and the bundle for bandwidth, which is what the FCP numbers on the
// low-end profile are made of. Injecting it here keeps the hint tied to the same
// decision that starts the engine.
//
// The second fetch (Phaser's own) is not wasted: `/assets/*` is served
// `must-revalidate`, so it revalidates with a 304 and no body.

/**
 * Path of the card atlas, relative like the loader URL it must match exactly —
 * a different string would be a different cache entry.
 */
export const CARD_ATLAS_URL = "assets/images/spritesheet@1x.png";

/** Id of the injected element, so repeated boots cannot stack hints. */
const LINK_ID = "card-atlas-preload";

/** The slice of `Document` this module needs, so it can be tested without a DOM. */
export interface HintDocumentLike {
  querySelector(selectors: string): unknown;
  createElement(tagName: "link"): HintLinkLike;
  head: { appendChild(node: HintLinkLike): unknown };
}

export interface HintLinkLike {
  setAttribute(name: string, value: string): void;
}

/**
 * Ask the browser to start fetching the card atlas.
 *
 * Returns `true` if a hint was added, `false` if one was already present.
 * Safe to call on every engine boot.
 */
export function preloadCardAtlas(
  doc: HintDocumentLike = document as unknown as HintDocumentLike,
): boolean {
  if (doc.querySelector(`#${LINK_ID}`)) return false;

  const link = doc.createElement("link");
  link.setAttribute("id", LINK_ID);
  link.setAttribute("rel", "preload");
  link.setAttribute("as", "image");
  link.setAttribute("href", CARD_ATLAS_URL);
  doc.head.appendChild(link);

  return true;
}
