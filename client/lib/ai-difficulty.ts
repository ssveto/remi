// client/lib/ai-difficulty.ts
//
// One list of bot difficulties, shared by the single-player setup screen and the
// multiplayer lobby so the two cannot offer different tiers or label them
// differently.
//
// The values are the canonical `AIDifficulty` strings the engine and the server
// already use; only the labels are client-side.
import { AIDifficulty } from "@shared/index";

export interface DifficultyOption {
  value: AIDifficulty;
  label: string;
  /** One line explaining what the tier actually does. */
  hint: string;
}

export const DIFFICULTY_OPTIONS: readonly DifficultyOption[] = [
  {
    value: AIDifficulty.EASY,
    label: "Lako",
    hint: "Često promaši i igra raštrkano",
  },
  {
    value: AIDifficulty.MEDIUM,
    label: "Srednje",
    hint: "Solidno skuplja meldove",
  },
  {
    value: AIDifficulty.HARD,
    label: "Teško",
    hint: "Prati protivnike i čuva karte",
  },
  {
    value: AIDifficulty.EXPERT,
    label: "Ekspert",
    hint: "Računa isplatu i blokira protivnike",
  },
];

export const DEFAULT_DIFFICULTY: AIDifficulty = AIDifficulty.EXPERT;

/** Coerce an arbitrary string (localStorage, a socket payload) to a tier. */
export function normalizeDifficulty(value: unknown): AIDifficulty {
  return DIFFICULTY_OPTIONS.some((option) => option.value === value)
    ? (value as AIDifficulty)
    : DEFAULT_DIFFICULTY;
}

export function difficultyLabel(value: AIDifficulty): string {
  return (
    DIFFICULTY_OPTIONS.find((option) => option.value === value)?.label ?? value
  );
}
