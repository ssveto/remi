import {
  VOICE_CLIP_MAX_SECONDS,
  VOICE_CLIP_BYTES_PER_SECOND,
  VOICE_CLIP_MAX_BYTES,
  isWithinVoiceClipLimit,
} from "./voice-clip";

describe("voice-clip limits", () => {
  test("exposes the byte cap agreed with the server (max seconds * bytes/s)", () => {
    expect(VOICE_CLIP_MAX_SECONDS).toBe(5);
    expect(VOICE_CLIP_BYTES_PER_SECOND).toBe(6 * 1024);
    expect(VOICE_CLIP_MAX_BYTES).toBe(
      VOICE_CLIP_MAX_SECONDS * VOICE_CLIP_BYTES_PER_SECOND,
    );
    expect(VOICE_CLIP_MAX_BYTES).toBe(30_720); // guards the client/server contract
  });

  test("isWithinVoiceClipLimit accepts 1..cap and rejects empty/over-cap", () => {
    expect(isWithinVoiceClipLimit(0)).toBe(false); // empty clip
    expect(isWithinVoiceClipLimit(-1)).toBe(false); // defensive
    expect(isWithinVoiceClipLimit(1)).toBe(true);
    expect(isWithinVoiceClipLimit(VOICE_CLIP_MAX_BYTES)).toBe(true); // exactly at cap
    expect(isWithinVoiceClipLimit(VOICE_CLIP_MAX_BYTES + 1)).toBe(false);
  });
});
