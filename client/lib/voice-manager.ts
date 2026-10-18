import { NetworkManager } from "./network-manager";
import { SocketEvent } from "../../shared/types/socket-events";
import type { VoiceClipBroadcastData } from "../../shared/types/socket-events";
import { isWithinVoiceClipLimit } from "../../shared/";

const CLIP_MAX_MS = 5000;
// Opus voice is transparent well below 48 kbps; 24 kbps leaves generous
// headroom under the server's byte cap (5 s * 6 KB/s = 30 KB) so a clip is
// never rejected for size. See shared/voice-clip.ts.
const OPUS_BITRATE = 24000;

export class VoiceClipManager {
  private networkManager: NetworkManager;
  private roomId: string;
  private playerId: string;
  private mediaRecorder: MediaRecorder | null = null;
  private recordingChunks: Blob[] = [];
  private recordingStartTime = 0;
  private destroyed = false;
  private heldStream: MediaStream | null = null;
  private clipQueue: {
    url: string;
    audio: HTMLAudioElement;
    playerId: string;
  }[] = [];
  private mutedPlayers: Set<string> = new Set();
  private activeSpeakerId: string | null = null;
  private currentAudio: HTMLAudioElement | null = null;
  private onSpeakingChangeListeners: Set<(playerId: string | null) => void> =
    new Set();
  constructor(
    networkManager: NetworkManager,
    roomId: string,
    playerId: string,
  ) {
    this.networkManager = networkManager;
    this.roomId = roomId;
    this.playerId = playerId;

    this.networkManager.on(SocketEvent.VOICE_CLIP, this.handleIncomingClip);
  }

  async prepare(): Promise<void> {
    if (this.heldStream || this.destroyed) return;
    try {
      this.heldStream = await navigator.mediaDevices.getUserMedia({
        audio: { echoCancellation: true, noiseSuppression: true },
      });
    } catch {
      console.warn("[VOICE] Mic access denied");
    }
  }

  release(): void {
    if (this.heldStream) {
      this.heldStream.getTracks().forEach((t) => t.stop());
      this.heldStream = null;
    }
  }

  async startTalking(): Promise<void> {
    if (this.destroyed || this.mediaRecorder) return;
    if (!this.heldStream) return;

    this.recordingChunks = [];
    this.recordingStartTime = Date.now();

    const mimeType = MediaRecorder.isTypeSupported("audio/webm;codecs=opus")
      ? "audio/webm;codecs=opus"
      : "audio/webm";

    this.mediaRecorder = new MediaRecorder(this.heldStream, {
      mimeType,
      audioBitsPerSecond: OPUS_BITRATE,
    });

    this.mediaRecorder.ondataavailable = (e) => {
      if (e.data.size > 0) this.recordingChunks.push(e.data);
    };

    this.mediaRecorder.onstop = () => {
      const elapsed = Date.now() - this.recordingStartTime;
      const actualDuration = Math.min(elapsed, CLIP_MAX_MS);

      const blob = new Blob(this.recordingChunks, { type: mimeType });
      if (blob.size === 0) {
        this.mediaRecorder = null;
        return;
      }

      blob.arrayBuffer().then((buffer) => {
        if (this.destroyed) return;

        // Never emit a clip the server will drop. With the bitrate headroom
        // above this is a safety net for browsers that ignore the bitrate hint.
        if (!isWithinVoiceClipLimit(buffer.byteLength)) {
          console.warn(
            `[VOICE] Clip of ${buffer.byteLength} bytes exceeds the server limit — not sent`,
          );
          this.mediaRecorder = null;
          return;
        }

        const clipId = crypto.randomUUID();
        this.networkManager.emitBinaryToServer(
          SocketEvent.VOICE_CLIP,
          { roomId: this.roomId, clipId, durationMs: actualDuration },
          buffer,
        );
      });

      this.mediaRecorder = null;
    };

    this.mediaRecorder.start(1000);
    setTimeout(() => {
      if (this.mediaRecorder && this.mediaRecorder.state === "recording") {
        this.mediaRecorder.stop();
      }
    }, CLIP_MAX_MS);
  }

  stopTalking(): void {
    if (this.mediaRecorder && this.mediaRecorder.state === "recording") {
      this.mediaRecorder.stop();
    }
  }

  mutePlayer(playerId: string): void {
    if (this.destroyed) return;

    if (this.mutedPlayers.has(playerId)) {
      this.mutedPlayers.delete(playerId);
      return;
    }

    this.mutedPlayers.add(playerId);

    // Remove all queued clips from this player
    this.clipQueue = this.clipQueue.filter((e) => e.playerId !== playerId);

    // If currently playing their clip, stop it immediately
    if (this.activeSpeakerId === playerId && this.currentAudio) {
      this.currentAudio.pause();
      this.currentAudio.onended = null;
      this.currentAudio.onerror = null;
      this.currentAudio.remove();
      URL.revokeObjectURL(this.currentAudio.src);
      this.currentAudio = null;
      this.playNext();
    }
  }

  isPlayerMuted(playerId: string): boolean {
    return this.mutedPlayers.has(playerId);
  }

  isPlayerSpeaking(playerId: string): boolean {
    return this.activeSpeakerId === playerId;
  }

  destroy(): void {
    this.destroyed = true;
    this.stopTalking();
    this.release();

    if (this.currentAudio) {
      this.currentAudio.pause();
      this.currentAudio.onended = null;
      this.currentAudio.onerror = null;
      const idx = this.clipQueue.findIndex(
        (e) => e.audio === this.currentAudio,
      );
      if (idx !== -1) {
        const entry = this.clipQueue.splice(idx, 1)[0];
        URL.revokeObjectURL(entry.url);
        entry.audio.remove();
      } else {
        URL.revokeObjectURL(this.currentAudio.src);
      }
      this.currentAudio.remove();
      this.currentAudio = null;
    }

    for (const entry of this.clipQueue) {
      URL.revokeObjectURL(entry.url);
      entry.audio.remove();
    }
    this.clipQueue = [];

    this.networkManager.off(SocketEvent.VOICE_CLIP, this.handleIncomingClip);
  }

  addOnSpeakingChangeListener(cb: (playerId: string | null) => void): void {
    this.onSpeakingChangeListeners.add(cb);
  }

  removeOnSpeakingChangeListener(cb: (playerId: string | null) => void): void {
    this.onSpeakingChangeListeners.delete(cb);
  }

  private enqueueClip(url: string, playerId: string): void {
    const audio = document.createElement("audio");
    audio.src = url;
    audio.autoplay = false;
    audio.setAttribute("playsinline", "");
    document.body.appendChild(audio);

    if (this.clipQueue.length >= 2) {
      const evicted = this.clipQueue.shift()!;
      URL.revokeObjectURL(evicted.url);
      evicted.audio.remove();
    }

    this.clipQueue.push({ url, audio, playerId });

    if (!this.currentAudio) {
      this.playNext();
    }
  }

  private playNext(): void {
    const entry = this.clipQueue.shift();
    if (!entry) {
      this.currentAudio = null;
      this.activeSpeakerId = null;
      this.onSpeakingChangeListeners.forEach((cb) => cb(null));
      return;
    }

    this.currentAudio = entry.audio;
    this.activeSpeakerId = entry.playerId;
    this.onSpeakingChangeListeners.forEach((cb) => cb(entry.playerId));

    const cleanup = () => {
      URL.revokeObjectURL(entry.url);
      entry.audio.remove();
      this.currentAudio = null;
      this.activeSpeakerId = null;
      this.playNext();
    };

    entry.audio.onended = cleanup;
    entry.audio.onerror = cleanup;

    entry.audio.play().catch(() => {
      cleanup();
    });
  }

  private handleIncomingClip = (
    data: VoiceClipBroadcastData,
    buffer: ArrayBuffer,
  ): void => {
    if (this.destroyed || data.from === this.playerId) return;
    if (this.mutedPlayers.has(data.from)) return;

    const blob = new Blob([buffer]);
    const url = URL.createObjectURL(blob);
    this.enqueueClip(url, data.from);
  };
}
