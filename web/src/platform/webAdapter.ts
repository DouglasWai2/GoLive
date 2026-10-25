import type {
  HardwareAccelerationSupport,
  IceCandidateInit,
  PlatformAdapter,
  RTCPeerConnection as CorePeerConnection,
  VideoCodecPreference,
} from "@golive/core";
import { availableVideoCodecs, detectHardwareAcceleration, orderVideoCodecs } from "@golive/core";
import {
  captureProcessedMicrophone,
  releaseProcessedMicrophone,
} from "../audio/microphoneAudio";

/*
 * Browser adapter: navigator.mediaDevices + native WebRTC globals.
 */
let hwAccelCache: HardwareAccelerationSupport | null = null;
type BrowserVideoCodec = NonNullable<ReturnType<typeof RTCRtpSender.getCapabilities>>["codecs"][number];

async function getHardwareAcceleration(): Promise<HardwareAccelerationSupport> {
  if (hwAccelCache) return hwAccelCache;
  hwAccelCache = await detectHardwareAcceleration();
  return hwAccelCache;
}

export function getBrowserScreenVideoCodecs(): VideoCodecPreference[] {
  try {
    return availableVideoCodecs(RTCRtpSender.getCapabilities("video")?.codecs ?? []);
  } catch {
    return [];
  }
}

/** Manual choices are exclusive; keep repair codecs for retransmission and FEC. */
export function selectScreenSenderCodecs(
  codecs: BrowserVideoCodec[],
  preference: VideoCodecPreference,
  hwAccel?: HardwareAccelerationSupport,
): BrowserVideoCodec[] {
  const ordered = orderVideoCodecs(codecs, hwAccel);
  if (preference === "auto") return ordered;

  const isSelected = (codec: BrowserVideoCodec) => availableVideoCodecs([codec]).includes(preference);
  const selected = ordered.filter(isSelected);
  if (selected.length === 0) return []; // Never silently stream a different codec.

  return ordered.filter((codec) =>
    isSelected(codec)
    || ["video/rtx", "video/red", "video/ulpfec"].includes(codec.mimeType.toLowerCase()),
  );
}

export const webAdapter: PlatformAdapter = {
  getDisplayMedia: async (constraints) => {
    const stream = await navigator.mediaDevices.getDisplayMedia({
      ...constraints,
      // Exclude current tab (GoLive call) from share targets to avoid "hall of mirrors"
      selfBrowserSurface: "exclude" as const,
      // Allow system audio for entire-screen shares (user wants tab/window audio too).
      // Chrome 119+: systemAudio: "include" offers system audio for monitor shares.
      systemAudio: "include" as const,
      audio: constraints.audio ? {
        echoCancellation: false,
        noiseSuppression: false,
        autoGainControl: false,
        channelCount: { ideal: 2 },
        // Chrome 141+: filter out GoLive's own audio from captured system audio.
        // Prevents echo when viewers hear their own voices back through the screen share.
        restrictOwnAudio: true,
      } : false,
    } as DisplayMediaStreamOptions);

    // Shared playback is music/media, not microphone speech. Browsers may ignore
    // capture constraints, but this hint also informs the WebRTC audio encoder.
    for (const track of stream.getAudioTracks()) {
      track.contentHint = "music";
    }
    const audioTrack = stream.getAudioTracks()[0];

    if (audioTrack) {
      const settings = audioTrack?.getSettings();

      console.log("Áudio capturado:", settings);
    }

    return stream;
  },

  getUserMedia: captureProcessedMicrophone,
  releaseMediaStream: releaseProcessedMicrophone,

  isCaptureRejected: (error) =>
    error instanceof DOMException && error.name === "NotAllowedError",

  serializeCandidate: (candidate) =>
    (candidate as RTCIceCandidate).toJSON() as IceCandidateInit,

  createPeerConnection: ({ iceServers }) =>
    new RTCPeerConnection({ iceServers }) as unknown as CorePeerConnection,

  configureVideoCodecs: async (connection, { preferredCodec }) => {
    if (
      typeof RTCRtpSender === "undefined"
      || typeof RTCRtpSender.getCapabilities !== "function"
      || typeof RTCPeerConnection.prototype.getTransceivers !== "function"
    ) {
      if (preferredCodec !== "auto") throw new Error("Video codec selection is unavailable in this browser");
      return;
    }

    const capabilities = RTCRtpSender.getCapabilities("video");

    if (!capabilities) {
      if (preferredCodec !== "auto") throw new Error("Video codec capabilities are unavailable in this browser");
      return;
    }

    const hwAccel = preferredCodec === "auto" ? await getHardwareAcceleration() : undefined;
    const codecs = selectScreenSenderCodecs(capabilities.codecs, preferredCodec, hwAccel);
    if (codecs.length === 0) {
      throw new Error(`Selected screen video codec ${preferredCodec} is unavailable`);
    }
    const peerConnection = connection as unknown as RTCPeerConnection;

    // iOS (Safari & Chrome): VideoToolbox hardware decoder struggles with H.264 High Profile
    // negotiated by desktop senders. Prefer VP8/VP9 on receiver side to avoid
    // software decoding fallback which causes severe stuttering.
    const isIOSWebKit =
      /iPhone|iPad|iPod/.test(navigator.userAgent) &&
      /Safari/.test(navigator.userAgent);

    const receiverCodecs = isIOSWebKit
      ? codecs.filter((c) => !c.mimeType.toLowerCase().includes("h264"))
      : codecs;

    let senderConfigured = false;
    for (const transceiver of peerConnection.getTransceivers()) {
      // Sender side (local track): use negotiated preference
      if (typeof transceiver.setCodecPreferences !== "function") {
        if (preferredCodec !== "auto" && transceiver.sender.track?.kind === "video") {
          throw new Error("Video codec selection is unavailable for this screen");
        }
        continue;
      }
      if (transceiver.sender.track?.kind === "video") {
        transceiver.setCodecPreferences(codecs);
        senderConfigured = true;
      } else if (transceiver.receiver.track?.kind === "video" && receiverCodecs.length > 0) {
        // A sender transceiver also has a receiver track; don't overwrite the send choice.
        transceiver.setCodecPreferences(receiverCodecs);
      }
    }
    if (preferredCodec !== "auto" && !senderConfigured) {
      throw new Error("No configurable screen video sender was found");
    }
  },
};
