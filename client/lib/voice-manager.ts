import { NetworkManager } from "./network-manager";
import { SocketEvent } from "../../shared/types/socket-events";
import { authFetch } from "./auth";

const FALLBACK_ICE_SERVERS: RTCIceServer[] = [
  { urls: "stun:stun.l.google.com:19302" },
  { urls: "stun:stun1.l.google.com:19302" },
];

export class VoiceManager {
  private networkManager: NetworkManager;
  private roomId: string;
  private playerId: string;
  private peerConnections = new Map<string, RTCPeerConnection>();
  private localStream: MediaStream | null = null;
  private remoteAudios = new Map<string, HTMLAudioElement>();
  private shouldBeTalking = false;
  private destroyed = false;
  private iceServers: RTCIceServer[] = FALLBACK_ICE_SERVERS;

  constructor(
    networkManager: NetworkManager,
    roomId: string,
    playerId: string,
  ) {
    this.networkManager = networkManager;
    this.roomId = roomId;
    this.playerId = playerId;

    this.networkManager.on(SocketEvent.VOICE_OFFER, this.handleOffer);
    this.networkManager.on(SocketEvent.VOICE_ANSWER, this.handleAnswer);
    this.networkManager.on(SocketEvent.VOICE_ICE_CANDIDATE, this.handleIceCandidate);
    this.networkManager.on(SocketEvent.VOICE_PEER_JOINED, this.handlePeerJoined);
    this.networkManager.on(SocketEvent.VOICE_PEER_LEFT, this.handlePeerLeft);

    this.init();
  }

  private async init(): Promise<void> {
    await this.fetchIceServers();
    if (!this.destroyed) {
      this.networkManager.emitToServer(SocketEvent.VOICE_JOIN, { roomId: this.roomId });
    }
  }

  private async fetchIceServers(): Promise<void> {
    try {
      const res = await authFetch("/api/voice/turn-credentials");
      if (!res.ok) return;
      const data = await res.json();
      if (data.iceServers?.length > 0) {
        this.iceServers = data.iceServers;
      }
    } catch {
      // Fall back to STUN-only — TURN unavailable
    }
  }

  async startTalking(): Promise<void> {
    if (this.shouldBeTalking || this.destroyed) return;
    console.warn(`[voice] startTalking shouldBeTalking=${this.shouldBeTalking} destroyed=${this.destroyed} hasStream=${!!this.localStream}`);
    this.shouldBeTalking = true;

    await this.ensureLocalStream();

    if (!this.shouldBeTalking || this.destroyed) {
      if (this.localStream) disableTracks(this.localStream);
      return;
    }
    if (this.localStream) {
      enableTracks(this.localStream);
      this.probeOutboundAudio(1000);
    }
  }

  stopTalking(): void {
    console.warn(`[voice] stopTalking hasStream=${!!this.localStream}`);
    this.shouldBeTalking = false;
    if (this.localStream) disableTracks(this.localStream);
  }

  destroy(): void {
    this.destroyed = true;
    this.stopTalking();

    this.networkManager.emitToServer(SocketEvent.VOICE_LEAVE, { roomId: this.roomId });

    for (const pc of this.peerConnections.values()) pc.close();
    this.peerConnections.clear();

    for (const el of this.remoteAudios.values()) el.remove();
    this.remoteAudios.clear();

    if (this.localStream) {
      this.localStream.getTracks().forEach((t) => t.stop());
      this.localStream = null;
    }

    this.networkManager.off(SocketEvent.VOICE_OFFER, this.handleOffer);
    this.networkManager.off(SocketEvent.VOICE_ANSWER, this.handleAnswer);
    this.networkManager.off(SocketEvent.VOICE_ICE_CANDIDATE, this.handleIceCandidate);
    this.networkManager.off(SocketEvent.VOICE_PEER_JOINED, this.handlePeerJoined);
    this.networkManager.off(SocketEvent.VOICE_PEER_LEFT, this.handlePeerLeft);
  }

  private async ensureLocalStream(): Promise<void> {
    if (this.localStream) return;
    try {
      this.localStream = await navigator.mediaDevices.getUserMedia({
        audio: { echoCancellation: true, noiseSuppression: true },
      });
      disableTracks(this.localStream);
      const track = this.localStream.getAudioTracks()[0];
      console.warn(`[voice] got mic track=${!!track} enabled=${track?.enabled} peerCount=${this.peerConnections.size}`);
      if (track) {
        let replaced = 0;
        for (const pc of this.peerConnections.values()) {
          const sender = pc.getSenders().find((s) => s.track === null);
          if (sender) { await sender.replaceTrack(track); replaced++; }

        }
        console.warn(`[voice] replaceTrack matched ${replaced} sender(s)`);
      }
    } catch {
      console.warn("Mic access denied — PTT won't send audio");
    }
  }

  private probeOutboundAudio(afterMs: number): void {
    const sample = async () => {
      for (const [peerId, pc] of this.peerConnections) {
        const stats = await pc.getStats();
        let packets = 0, bytes = 0;
        stats.forEach((r) => {
          if (r.type === "outbound-rtp" && (r as any).kind === "audio") {
            packets = (r as any).packetsSent ?? 0;
            bytes = (r as any).bytesSent ?? 0;
          }
        });
        console.warn(`[voice] stats(${peerId.slice(0,8)}) packetsSent=${packets} bytesSent=${bytes}`);
      }
    };
    setTimeout(sample, afterMs);
  }

  private createPeerConnection(peerId: string): RTCPeerConnection {
    const pc = new RTCPeerConnection({ iceServers: this.iceServers });
    this.peerConnections.set(peerId, pc);

    pc.onicecandidate = (e) => {
      if (!e.candidate || this.destroyed) return;
      this.networkManager.emitToServer(SocketEvent.VOICE_ICE_CANDIDATE, {
        to: peerId,
        candidate: e.candidate.toJSON(),
        roomId: this.roomId,
      });
    };

    pc.ontrack = (e) => {
      console.warn(`[voice] ontrack peer=${peerId} streams=${e.streams.length} track=${e.track?.kind}/${e.track?.readyState}`);
      if (this.destroyed) return;
      this.remoteAudios.get(peerId)?.remove();
      const audio = document.createElement("audio");
      audio.srcObject = e.streams[0];
      audio.autoplay = true;
      audio.setAttribute("playsinline", "");
      document.body.appendChild(audio);
      audio.play().catch((e) => console.warn(`[voice] audio.play() blocked for ${peerId}:`, e.name, e.message));
      this.remoteAudios.set(peerId, audio);
    };

    pc.onconnectionstatechange = () => {
      console.warn(`[voice] pc(${peerId}) state=${pc.connectionState}`);

      if (pc.connectionState === "failed" || pc.connectionState === "disconnected") {
        pc.close();
        this.peerConnections.delete(peerId);
        this.remoteAudios.get(peerId)?.remove();
        this.remoteAudios.delete(peerId);
      }
    };

    return pc;
  }

  private handlePeerJoined = (data: { peerId: string }): void => {
    if (this.destroyed || data.peerId === this.playerId) return;
    const iInitiate = this.playerId > data.peerId;
    console.warn(`[voice] peerJoined ${data.peerId} iInitiate=${iInitiate} me=${this.playerId}`);
    if (iInitiate) this.initConnection(data.peerId);
  };

  private handlePeerLeft = (data: { peerId: string }): void => {
    if (this.destroyed) return;
    this.peerConnections.get(data.peerId)?.close();
    this.peerConnections.delete(data.peerId);
    this.remoteAudios.get(data.peerId)?.remove();
    this.remoteAudios.delete(data.peerId);
  };

  private async initConnection(peerId: string): Promise<void> {
    if (this.peerConnections.has(peerId)) return;
    const pc = this.createPeerConnection(peerId);

    if (this.localStream) {
      for (const t of this.localStream.getAudioTracks()) {
        pc.addTrack(t, this.localStream);
      }
    } else {
      pc.addTransceiver("audio", { direction: "sendrecv" });
    }

    const offer = await pc.createOffer();
    console.warn(`[voice] offer transceivers=`,
      pc.getTransceivers().map((t) => ({ direction: t.direction, currentDirection: t.currentDirection, hasSenderTrack: !!t.sender?.track })));
    await pc.setLocalDescription(offer);
    this.networkManager.emitToServer(SocketEvent.VOICE_OFFER, {
      to: peerId,
      sdp: offer.sdp,
      roomId: this.roomId,
    });
  }

  private handleOffer = async (data: { from: string; sdp: string }): Promise<void> => {
    if (this.destroyed) return;
    let pc = this.peerConnections.get(data.from);
    if (!pc) pc = this.createPeerConnection(data.from);

    // Glare: we sent an offer first — higher-ID backs off
    if (pc.localDescription?.type === "offer" && !pc.remoteDescription) {
      if (this.playerId < data.from) return;
      pc.close();
      this.peerConnections.delete(data.from);
      pc = this.createPeerConnection(data.from);
    }

    await pc.setRemoteDescription(
      new RTCSessionDescription({ type: "offer", sdp: data.sdp }),
    );
    console.warn(`[voice] offer from ${data.from} hasLocalStream=${!!this.localStream} existingPC=${!!this.peerConnections.get(data.from)}`);
    console.warn(`[voice] after setRemoteDescription transceivers=`,
      pc.getTransceivers().map((t) => ({ direction: t.direction, hasSenderTrack: !!t.sender?.track })));

    if (this.localStream) {
      const audioSender = pc.getSenders().find((s) => s.track === null || s.track?.kind === "audio");
      const track = this.localStream.getAudioTracks()[0];
      if (audioSender && track && !audioSender.track) {
        await audioSender.replaceTrack(track);
      } else if (!audioSender) {
        for (const t of this.localStream.getAudioTracks()) {
          pc.addTrack(t, this.localStream);
        }
      }
    }

    const answer = await pc.createAnswer();
    await pc.setLocalDescription(answer);
    this.networkManager.emitToServer(SocketEvent.VOICE_ANSWER, {
      to: data.from,
      sdp: answer.sdp,
      roomId: this.roomId,
    });
  };

  private handleAnswer = (data: { from: string; sdp: string }): void => {
    if (this.destroyed) return;
    const pc = this.peerConnections.get(data.from);
    if (!pc) return;
    pc.setRemoteDescription(
      new RTCSessionDescription({ type: "answer", sdp: data.sdp }),
    ).catch((e) => console.warn(`[voice] setRemoteDescription(answer) failed from ${data.from}:`, e));
  };

  private handleIceCandidate = (data: { from: string; candidate: any }): void => {
    if (this.destroyed) return;
    const pc = this.peerConnections.get(data.from);
    if (!pc) return;
    pc.addIceCandidate(new RTCIceCandidate(data.candidate)).catch((e) => console.warn(`[voice] addIceCandidate failed from ${data.from}:`, e));
  };
}

function enableTracks(stream: MediaStream): void {
  stream.getAudioTracks().forEach((t) => {
    t.enabled = true;
    console.warn(`[voice] track+ id=${t.id.slice(0,8)} enabled=${t.enabled} muted=${t.muted} readyState=${t.readyState}`);
  });
}

function disableTracks(stream: MediaStream): void {
  stream.getAudioTracks().forEach((t) => {
    t.enabled = false;
    console.warn(`[voice] track- id=${t.id.slice(0,8)} enabled=${t.enabled} muted=${t.muted} readyState=${t.readyState}`);
  });
}
