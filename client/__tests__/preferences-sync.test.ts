// client/__tests__/preferences-sync.test.ts
//
// Theme and deck are local-first (both persist to localStorage on their own) and
// account-synced when signed in. These pin the three rules that keep that from
// becoming confusing:
//
//   1. a guest still gets their own choice, with no network involved;
//   2. a fresh device adopts the account's saved values;
//   3. an account with nothing saved adopts the device's choice instead of
//      resetting it to the defaults.
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  jest,
} from "@jest/globals";

(globalThis as any).window = { location: { origin: "http://localhost" } };

jest.unstable_mockModule("../lib/auth", () => ({
  fetchPreferences: jest.fn(),
  savePreferences: jest.fn(),
  getCachedSession: jest.fn(),
}));

const auth = await import("../lib/auth");
const { CARD_DECKS, getActiveCardDeck, resetActiveCardDeck } =
  await import("../lib/card-decks");
const { getActivePaletteId, setActivePalette, PALETTES } =
  await import("../lib/palette");
const {
  applyPreferences,
  cancelQueuedPreferencesSave,
  isSignedIn,
  queuePreferencesSave,
  syncPreferencesFromServer,
} = await import("../lib/preferences-sync");

const fetchPreferences = auth.fetchPreferences as jest.MockedFunction<
  typeof auth.fetchPreferences
>;
const savePreferences = auth.savePreferences as jest.MockedFunction<
  typeof auth.savePreferences
>;
const getCachedSession = auth.getCachedSession as jest.MockedFunction<
  typeof auth.getCachedSession
>;

function signedIn(): void {
  getCachedSession.mockReturnValue({ displayName: "Tester" });
}

function guest(): void {
  getCachedSession.mockReturnValue(null);
}

let store: Map<string, string>;

beforeEach(() => {
  // A real store: the sync logic reads "what did the player explicitly choose"
  // back out of it, so a no-op stub would hide half the behaviour.
  store = new Map<string, string>();
  (globalThis as any).localStorage = {
    getItem: (k: string) => store.get(k) ?? null,
    setItem: (k: string, v: string) => void store.set(k, v),
    removeItem: (k: string) => void store.delete(k),
  };
  resetActiveCardDeck();
  setActivePalette(PALETTES[0].id);
  // Seeding the active theme above writes to the store; clear it so each test
  // starts from "nothing was ever chosen".
  store.clear();
  fetchPreferences.mockReset();
  savePreferences.mockReset();
  savePreferences.mockResolvedValue({
    themeId: null,
    cardDeckId: null,
    cardBackId: null,
  });
  getCachedSession.mockReset();
  cancelQueuedPreferencesSave();
});

afterEach(() => {
  cancelQueuedPreferencesSave();
});

describe("applyPreferences", () => {
  it("applies the saved theme and deck", () => {
    const result = applyPreferences({
      themeId: "meadow",
      cardDeckId: "flat-night",
      cardBackId: null,
    });

    expect(getActivePaletteId()).toBe("meadow");
    expect(getActiveCardDeck().id).toBe("flat-night");
    expect(result).toMatchObject({ themeChanged: true, deckChanged: true });
  });

  it("reports no change when the values already match", () => {
    setActivePalette("meadow");
    resetActiveCardDeck();

    const result = applyPreferences({
      themeId: "meadow",
      cardDeckId: CARD_DECKS[0].id,
      cardBackId: null,
    });

    expect(result).toMatchObject({ themeChanged: false, deckChanged: false });
  });

  it("ignores an unknown theme instead of blanking the current one", () => {
    setActivePalette("meadow");

    const result = applyPreferences({
      themeId: "theme-from-a-future-build",
      cardDeckId: null,
      cardBackId: null,
    });

    expect(getActivePaletteId()).toBe("meadow");
    expect(result.themeChanged).toBe(false);
  });

  it("ignores an unknown deck instead of leaving none selected", () => {
    const result = applyPreferences({
      themeId: null,
      cardDeckId: "gone",
      cardBackId: null,
    });

    expect(getActiveCardDeck().id).toBe(CARD_DECKS[0].id);
    expect(result.deckChanged).toBe(false);
  });

  it("treats null as 'nothing saved'", () => {
    const result = applyPreferences(null);
    expect(result).toMatchObject({ themeChanged: false, deckChanged: false });
  });
});

describe("syncPreferencesFromServer", () => {
  it("does nothing for a guest", async () => {
    guest();
    await expect(syncPreferencesFromServer()).resolves.toBeNull();
    expect(fetchPreferences).not.toHaveBeenCalled();
  });

  it("adopts the account's saved values on a fresh device", async () => {
    signedIn();
    fetchPreferences.mockResolvedValue({
      themeId: "ember",
      cardDeckId: "flat-night",
      cardBackId: null,
    });

    const result = await syncPreferencesFromServer();

    expect(result).toMatchObject({ themeChanged: true, deckChanged: true });
    expect(getActivePaletteId()).toBe("ember");
    expect(getActiveCardDeck().id).toBe("flat-night");
  });

  it("uploads a local choice the account has not saved yet", async () => {
    signedIn();
    setActivePalette("coast"); // an explicit choice, so it is persisted
    fetchPreferences.mockResolvedValue({
      themeId: null,
      cardDeckId: null,
      cardBackId: null,
    });

    const result = await syncPreferencesFromServer();

    // Nothing changed locally, but the choice is now on the account. The deck
    // and back are absent: their defaults were never a decision, so they are
    // not uploaded.
    expect(result).toMatchObject({ themeChanged: false, deckChanged: false });
    expect(savePreferences).toHaveBeenCalledWith({ themeId: "coast" });
  });

  it("uploads nothing when the player never chose anything", async () => {
    signedIn();
    fetchPreferences.mockResolvedValue({
      themeId: null,
      cardDeckId: null,
      cardBackId: null,
    });

    await syncPreferencesFromServer();

    // A random first-visit theme and the default deck are not preferences;
    // uploading them would freeze that random pick forever.
    expect(savePreferences).not.toHaveBeenCalled();
  });

  it("keeps the local choice when the fetch fails", async () => {
    signedIn();
    setActivePalette("coast");
    fetchPreferences.mockResolvedValue(null);

    await expect(syncPreferencesFromServer()).resolves.toBeNull();
    expect(getActivePaletteId()).toBe("coast");
    expect(savePreferences).not.toHaveBeenCalled();
  });

  it("still adopts the theme when only the deck was saved", async () => {
    signedIn();
    fetchPreferences.mockResolvedValue({
      themeId: "ember",
      cardDeckId: null,
      cardBackId: null,
    });

    await syncPreferencesFromServer();

    expect(getActivePaletteId()).toBe("ember");
    // A half-saved account is not "empty", so no upload happens.
    expect(savePreferences).not.toHaveBeenCalled();
  });
});

describe("queuePreferencesSave", () => {
  it("does not write for a guest", async () => {
    guest();
    queuePreferencesSave(0);
    await new Promise((r) => setTimeout(r, 10));
    expect(savePreferences).not.toHaveBeenCalled();
  });

  it("saves the current choices once, coalescing a burst", async () => {
    signedIn();
    setActivePalette("aurora");

    queuePreferencesSave(0);
    queuePreferencesSave(0);
    queuePreferencesSave(0);
    await new Promise((r) => setTimeout(r, 10));

    expect(savePreferences).toHaveBeenCalledTimes(1);
    // Aurora was just chosen, so that is the only stored preference.
    expect(savePreferences).toHaveBeenCalledWith({ themeId: "aurora" });
  });

  it("drops a queued save when cancelled", async () => {
    signedIn();
    queuePreferencesSave(0);
    cancelQueuedPreferencesSave();
    await new Promise((r) => setTimeout(r, 10));

    expect(savePreferences).not.toHaveBeenCalled();
  });
});

describe("isSignedIn", () => {
  it("follows the cached session", () => {
    guest();
    expect(isSignedIn()).toBe(false);
    signedIn();
    expect(isSignedIn()).toBe(true);
  });
});
