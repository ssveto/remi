// client/lib/theme-identity.ts
//
// The non-colour half of a theme's identity. `palette.ts` owns the colours and
// the related eye styles; this module owns "what the theme *is*" in motion and
// shape:
//
//   ambience — the drifting particle mood layered over the backdrop
//   crest    — the small vector sigil used as the theme's emblem
//   familiar — the companion creature that tags along on the menu
//
// It is deliberately Phaser-free (like `palette.ts`, and unlike `eyes.ts`) so
// the mapping can be imported in plain unit tests and from any scene. Scenes
// read it through `themeIdentity(paletteId)` / `activeThemeIdentity()`.
//
//   const id = themeIdentity(getActivePalette().id);
//   createThemeBackground(scene, { mood: id.ambience });
//
import { getActivePalette } from "./palette";

/** The drifting particle weather layered over the themed backdrop. */
export type Ambience =
  | "fireflies"
  | "comets"
  | "glyphs"
  | "bubbles"
  | "embers"
  | "snow"
  | "clouds"
  | "petals";

/** The geometric emblem that gives a theme its signature shape. */
export type Crest =
  "leaf" | "star" | "bolt" | "wave" | "flame" | "crystal" | "sun";

/** The companion creature a theme brings along. */
export type Familiar =
  "sprite" | "wisp" | "drone" | "jelly" | "ember" | "hare" | "bee";

export interface ThemeIdentity {
  ambience: Ambience;
  crest: Crest;
  familiar: Familiar;
}

/** Every value of each axis — handy for exhaustive rendering / tests. */
export const AMBIENCES: Ambience[] = [
  "fireflies",
  "comets",
  "glyphs",
  "bubbles",
  "embers",
  "snow",
  "clouds",
  "petals",
];
export const CRESTS: Crest[] = [
  "leaf",
  "star",
  "bolt",
  "wave",
  "flame",
  "crystal",
  "sun",
];
export const FAMILIARS: Familiar[] = [
  "sprite",
  "wisp",
  "drone",
  "jelly",
  "ember",
  "hare",
  "bee",
];

/**
 * The identity each curated palette ships with. Keys mirror `PALETTES[].id`;
 * anything not listed here falls back to `DEFAULT_IDENTITY`, so adding a new
 * palette never breaks the backdrop (it just gets the default mood).
 */
const THEME_IDENTITY: Record<string, ThemeIdentity> = {
  emerald: { ambience: "fireflies", crest: "leaf", familiar: "sprite" },
  royal: { ambience: "comets", crest: "star", familiar: "wisp" },
  cyber: { ambience: "glyphs", crest: "bolt", familiar: "drone" },
  sapphire: { ambience: "bubbles", crest: "wave", familiar: "jelly" },
  ember: { ambience: "embers", crest: "flame", familiar: "ember" },
  aurora: { ambience: "snow", crest: "crystal", familiar: "hare" },
  sunny: { ambience: "clouds", crest: "sun", familiar: "bee" },
  meadow: { ambience: "petals", crest: "leaf", familiar: "hare" },
  coast: { ambience: "bubbles", crest: "wave", familiar: "jelly" },
};

const DEFAULT_IDENTITY: ThemeIdentity = {
  ambience: "comets",
  crest: "star",
  familiar: "wisp",
};

/** Identity for a palette id, falling back to a sensible default. */
export function themeIdentity(paletteId: string): ThemeIdentity {
  return THEME_IDENTITY[paletteId] ?? DEFAULT_IDENTITY;
}

/** Identity for the theme that is currently active. */
export function activeThemeIdentity(): ThemeIdentity {
  return themeIdentity(getActivePalette().id);
}
