/**
 * Voice-clip size limits shared by the client and the server.
 *
 * The server authoritatively caps a clip at
 *   VOICE_CLIP_MAX_SECONDS * VOICE_CLIP_BYTES_PER_SECOND bytes
 * (see server/src/config/env.ts -> VOICE_CLIP_MAX_SECONDS and the VOICE_CLIP
 * handler in server/src/game-server.ts). The client must never emit a clip
 * larger than that, otherwise the server drops it.
 */
export const VOICE_CLIP_MAX_SECONDS = 5;
export const VOICE_CLIP_BYTES_PER_SECOND = 6 * 1024;
export const VOICE_CLIP_MAX_BYTES =
  VOICE_CLIP_MAX_SECONDS * VOICE_CLIP_BYTES_PER_SECOND; // 30_720

/**
 * True when a recorded clip is non-empty and within the server's byte cap.
 * Used by the client to avoid emitting clips the server will reject.
 */
export function isWithinVoiceClipLimit(byteLength: number): boolean {
  return byteLength > 0 && byteLength <= VOICE_CLIP_MAX_BYTES;
}
