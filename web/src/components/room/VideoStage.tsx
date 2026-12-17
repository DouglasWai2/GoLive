import { useEffect, useRef, useState } from "react";
import type { RefObject } from "react";
import { CloseIcon, FullscreenExitIcon, ScreenIcon } from "../icons";
import { VideoTile } from "../VideoTile";
import { StreamStats } from "./StreamStats";
import { ParticipantsPanel, type ParticipantsPanelHandle } from "./ParticipantsPanel";
import { ParticipantsGrid } from "./ParticipantsGrid";
import type {
  CallStageSource,
  OutboundVideoStats,
  Peer,
  PeerConnectionState,
  RemoteVideoStats,
  SocketStatus,
  VoicePlaybackSettings,
} from "../../types";
import {
  exitFullscreen,
  getFullscreenElement,
  isElementFullscreenSupported,
  requestFullscreen,
  requestVideoFullscreen,
} from "../../utils/fullscreen";
import StatsButton from "./StatsButton";
import { VolumeControl } from "./VolumeControl";
import { useVideoPlaybackState } from "../../hooks/useVideoPlaybackState";
import { useDraggablePreview } from "../../hooks/useDraggablePreview";
import { VideoLoadingOverlay } from "../VideoLoadingOverlay";

type VideoStageProps = {
  localStream: MediaStream | null;
  localViewerCount: number;
  peers: Peer[];
  focusedPeerId: string | null;
  subscribedPeerIds: string[];
  onFocusPeer: (peerId: string) => void;
  onStopWatchingRemote: () => void;
  onStopWatchingPeer: (peerId: string) => void;
  stageSource: CallStageSource;
  onStageSourceChange: (source: CallStageSource) => void;
  remoteStreams: Record<string, MediaStream>;
  connectionStates: Record<string, PeerConnectionState>;
  remoteStats: Record<string, RemoteVideoStats | null>;
  outboundStats: Record<string, OutboundVideoStats>;
  localQuality: string | null;
  localName: string;
  status: SocketStatus;
  localMicMuted: boolean;
  deafened: boolean;
  voicePlaybackSettings: Record<string, VoicePlaybackSettings>;
  speakingPeerIds: Set<string>;
  onVoiceVolumeChange: (peerId: string, volume: number) => void;
  onTogglePeerVoiceMute: (peerId: string) => void;
  onLeaveDisconnected: () => void;
  participantsPanelRef: RefObject<ParticipantsPanelHandle | null>;
  onParticipantsOpenChange: (open: boolean) => void;
};

type CinemaScreenOverride = {
  stream: MediaStream;
  peerId: string;
  streamId: string;
  name: string;
};

const STATS_STORAGE_KEY = "golive.stats.enabled";
const VOLUME_STORAGE_KEY = "golive.volume";
const MUTED_STORAGE_KEY = "golive.muted";

function isNotAllowedError(error: unknown): boolean {
  return error instanceof DOMException && error.name === "NotAllowedError";
}

function isAppleMobileBrowser(): boolean {
  return /iPhone|iPad|iPod/.test(navigator.userAgent)
    || (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1);
}

function isIPadOSBrowser(): boolean {
  return /iPad/.test(navigator.userAgent)
    || (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1);
}

function isChromiumBrowser(): boolean {
  return /(?:Chrome|Chromium|Edg|OPR|SamsungBrowser|Vivaldi|YaBrowser)\//.test(navigator.userAgent)
    || "brave" in navigator;
}

export function VideoStage({ localStream, localViewerCount, peers, focusedPeerId, subscribedPeerIds, onFocusPeer, onStopWatchingRemote, onStopWatchingPeer, stageSource, onStageSourceChange, remoteStreams, connectionStates, remoteStats, outboundStats, localQuality, localName, status, localMicMuted, deafened, voicePlaybackSettings, speakingPeerIds, onVoiceVolumeChange, onTogglePeerVoiceMute, onLeaveDisconnected, participantsPanelRef, onParticipantsOpenChange }: VideoStageProps) {
  const [isFullscreen, setIsFullscreen] = useState(false);
  const [fullscreenPeerId, setFullscreenPeerId] = useState<string | null>(null);
  const [cinemaScreenOverride, setCinemaScreenOverride] = useState<CinemaScreenOverride | null>(null);
  const [showCinemaControls, setShowCinemaControls] = useState(false);
  const [cinemaAudioBlocked, setCinemaAudioBlocked] = useState(false);
  const [cinemaPlaybackBlocked, setCinemaPlaybackBlocked] = useState(false);
  const [statsEnabled, setStatsEnabled] = useState(() => {
    try {
      return localStorage.getItem(STATS_STORAGE_KEY) !== "0";
    } catch {
      return true;
    }
  });
  const [volume, setVolume] = useState(() => {
    try {
      const stored = Number(localStorage.getItem(VOLUME_STORAGE_KEY));
      return Number.isFinite(stored) && stored >= 0 && stored <= 1 ? stored : 1;
    } catch {
      return 1;
    }
  });
  const [muted, setMuted] = useState(() => {
    try {
      return localStorage.getItem(MUTED_STORAGE_KEY) === "1";
    } catch {
      return false;
    }
  });
  const cinemaRef = useRef<HTMLDivElement>(null);
  const cinemaVideoRef = useRef<HTMLVideoElement>(null);
  const cinemaControlsTimer = useRef<number | null>(null);

  const activeSharers = peers.filter((peer) => peer.sharing && Boolean(peer.streamId));
  const focusedPeer = activeSharers.find((peer) => peer.id === focusedPeerId);
  const focusedStreamId = focusedPeer?.streamId ?? null;
  const focusedStream = focusedStreamId ? remoteStreams[focusedStreamId] ?? null : null;
  const overridePeer = cinemaScreenOverride
    ? activeSharers.find((peer) => (
      peer.id === cinemaScreenOverride.peerId
      && peer.streamId === cinemaScreenOverride.streamId
    ))
    : undefined;
  const cinemaPeer = cinemaScreenOverride ? overridePeer : focusedStream ? focusedPeer : undefined;
  const cinemaStream = cinemaScreenOverride?.stream ?? focusedStream;
  const cinemaHasAudio = Boolean(cinemaStream?.getAudioTracks().length);
  const cinemaName = cinemaScreenOverride
    ? overridePeer?.name ?? cinemaScreenOverride.name
    : cinemaPeer?.name ?? "";
  const cinemaStreamId = cinemaScreenOverride?.streamId ?? focusedStreamId;
  const cinemaStats = cinemaStreamId ? remoteStats[cinemaStreamId] ?? null : null;
  const cinemaConnectionState = cinemaStreamId ? connectionStates[cinemaStreamId] : undefined;
  const cinemaPlaybackPhase = useVideoPlaybackState(
    cinemaVideoRef,
    cinemaStream,
    isFullscreen && Boolean(cinemaStream),
  );
  const localOutboundStats = peers.flatMap((peer) => {
    const stats = outboundStats[peer.id];
    return stats ? [stats] : [];
  });
  const mainSource: "local" | "remote" | null = stageSource === "none"
    ? null
    : stageSource === "local" && localStream
      ? "local"
      : focusedPeer
        ? "remote"
        : null;
  const showParticipantGrid = mainSource === null;
  const previewSource: "local" | "remote" | null = mainSource === "local" && focusedPeer
    ? "remote"
    : mainSource === "remote" && localStream
      ? "local"
      : null;
  const previewPosition = useDraggablePreview(
    previewSource === "local" ? "bottom-left" : "bottom-right",
  );
  const previewRef = previewPosition.previewRef;
  const participantGridDisplay: "grid" | "stage" | "preview" | "hidden" = showParticipantGrid
    ? "grid"
    : mainSource === "remote"
      ? "stage"
      : previewSource === "remote"
        ? "preview"
        : "hidden";
  const previewName = previewSource === "local"
    ? "Your screen"
    : focusedPeer
      ? `${focusedPeer.name}'s screen`
      : "Selected screen";
  const previewIsFullscreen = previewSource === "local"
    ? fullscreenPeerId === "local"
    : previewSource === "remote" && Boolean(focusedPeer) && fullscreenPeerId === focusedPeer?.id;
  const previewInteractionProps = previewSource && !previewIsFullscreen
    ? {
        onPointerDown: previewPosition.onPointerDown,
        onPointerMove: previewPosition.onPointerMove,
        onPointerUp: previewPosition.onPointerUp,
        onPointerCancel: previewPosition.onPointerCancel,
        onClick: previewPosition.onClick,
        onKeyDown: previewPosition.onKeyDown,
      }
    : {};
  const emptyTitle =
    status === "reconnecting"
      ? "Reconnecting to the room..."
      : status === "disconnected"
        ? "Connection lost"
        : `Connecting to ${focusedPeer?.name ?? "the selected"} screen...`;
  const emptyMessage =
    status === "reconnecting"
      ? "Your session will resume automatically when the connection returns."
      : status === "disconnected"
        ? "Leave and rejoin the room to start a new session."
        : "Connecting to the selected screen. You can stop watching at any time.";

  const clearCinemaControlsTimer = () => {
    if (cinemaControlsTimer.current !== null) {
      window.clearTimeout(cinemaControlsTimer.current);
      cinemaControlsTimer.current = null;
    }
  };

  const revealCinemaControls = () => {
    setShowCinemaControls(true);
    clearCinemaControlsTimer();
    cinemaControlsTimer.current = window.setTimeout(() => {
      setShowCinemaControls(false);
    }, 2500);
  };

  useEffect(() => {
    const onChange = () => {
      const element = getFullscreenElement();
      setIsFullscreen(element === cinemaRef.current);
      setFullscreenPeerId(element instanceof HTMLElement ? element.dataset.peerId ?? null : null);
      if (element !== cinemaRef.current) setCinemaScreenOverride(null);
    };

    document.addEventListener("fullscreenchange", onChange);
    document.addEventListener("webkitfullscreenchange", onChange);
    document.addEventListener("mozfullscreenchange", onChange);

    return () => {
      document.removeEventListener("fullscreenchange", onChange);
      document.removeEventListener("webkitfullscreenchange", onChange);
      document.removeEventListener("mozfullscreenchange", onChange);
    };
  }, []);

  useEffect(() => {
    if (!cinemaScreenOverride) return;
    const screenIsActive = peers.some((peer) => (
      peer.id === cinemaScreenOverride.peerId
      && peer.sharing
      && peer.streamId === cinemaScreenOverride.streamId
    ));
    if (!screenIsActive) setCinemaScreenOverride(null);
  }, [cinemaScreenOverride, peers]);

  useEffect(() => {
    if (!isFullscreen) {
      clearCinemaControlsTimer();
      setShowCinemaControls(false);
      return;
    }

    revealCinemaControls();

    return () => clearCinemaControlsTimer();
  }, [isFullscreen]);

  useEffect(() => {
    const video = cinemaVideoRef.current;
    let active = true;

    if (!video) return;

    if (isFullscreen && cinemaStream) {
      setCinemaPlaybackBlocked(false);
      video.volume = volume;
      video.muted = muted;
      video.srcObject = cinemaStream;

      void video.play().then(
        () => {
          if (active && video.srcObject === cinemaStream) {
            setCinemaAudioBlocked(false);
            setCinemaPlaybackBlocked(false);
          }
        },
        async (error: unknown) => {
          if (!active || video.srcObject !== cinemaStream) {
            return;
          }

          if (!isNotAllowedError(error)) {
            return;
          }

          video.muted = true;
          if (active) setCinemaAudioBlocked(cinemaHasAudio && !muted);

          try {
            await video.play();
            if (active && video.srcObject === cinemaStream) {
              setCinemaPlaybackBlocked(false);
            }
          } catch {
            if (active && video.srcObject === cinemaStream) {
              setCinemaPlaybackBlocked(true);
            }
          }
        },
      );
    } else {
      video.srcObject = null;
      setCinemaAudioBlocked(false);
      setCinemaPlaybackBlocked(false);
    }

    return () => {
      active = false;
      if (video.srcObject === cinemaStream) video.srcObject = null;
    };
  }, [cinemaHasAudio, cinemaStream, isFullscreen]);

  useEffect(() => {
    const video = cinemaVideoRef.current;
    const container = cinemaRef.current;
    if (!video || !container) return;

    const fit = () => {
      const videoWidth = video.videoWidth;
      const videoHeight = video.videoHeight;
      if (!videoWidth || !videoHeight) return;

      const containerWidth = container.clientWidth;
      const containerHeight = container.clientHeight;
      if (!containerWidth || !containerHeight) return;

      const scale = Math.min(containerWidth / videoWidth, containerHeight / videoHeight);
      video.style.width = `${Math.max(1, Math.floor(videoWidth * scale))}px`;
      video.style.height = `${Math.max(1, Math.floor(videoHeight * scale))}px`;
    };

    const fitNextFrame = () => window.requestAnimationFrame(fit);

    fit();
    video.addEventListener("resize", fit);
    video.addEventListener("loadedmetadata", fit);
    window.addEventListener("resize", fit);
    document.addEventListener("fullscreenchange", fitNextFrame);
    document.addEventListener("mozfullscreenchange", fitNextFrame);

    return () => {
      video.style.width = "";
      video.style.height = "";
      video.removeEventListener("resize", fit);
      video.removeEventListener("loadedmetadata", fit);
      window.removeEventListener("resize", fit);
      document.removeEventListener("fullscreenchange", fitNextFrame);
      document.removeEventListener("mozfullscreenchange", fitNextFrame);
    };
  }, [cinemaStream]);

  useEffect(() => {
    const video = cinemaVideoRef.current;
    if (!video) return;

    let active = true;
    const shouldMute = muted || cinemaAudioBlocked;
    video.volume = volume;
    video.muted = shouldMute;

    if (isFullscreen && cinemaHasAudio && !shouldMute) {
      void video.play().catch((error: unknown) => {
        if (active && video.srcObject === cinemaStream && isNotAllowedError(error)) {
          video.muted = true;
          setCinemaAudioBlocked(true);
        }
      });
    }

    return () => {
      active = false;
    };
  }, [cinemaAudioBlocked, cinemaHasAudio, cinemaStream, isFullscreen, muted, volume]);

  const hearCinemaAudio = async () => {
    const video = cinemaVideoRef.current;
    if (!video) return;

    video.volume = volume;
    video.muted = false;

    try {
      await video.play();
      setCinemaAudioBlocked(false);
      setCinemaPlaybackBlocked(false);
    } catch {
      setCinemaAudioBlocked(true);
    }
  };

  const retryCinemaPlayback = async () => {
    const video = cinemaVideoRef.current;
    if (!video) return;

    video.volume = volume;
    video.muted = muted || cinemaAudioBlocked;

    try {
      await video.play();
      setCinemaPlaybackBlocked(false);
    } catch {
      setCinemaPlaybackBlocked(true);
    }
  };

  const toggleFullscreen = async (sourceVideo: HTMLVideoElement, tile: HTMLElement) => {
    if (getFullscreenElement()) {
      await exitFullscreen();
      return;
    }

    // Prefer the original tile on iPadOS when element fullscreen is available.
    // If it is not, use Safari's native fullscreen on the original video; a
    // second video attached to the same WebRTC stream can render black there.
    if (isAppleMobileBrowser()) {
      if (isIPadOSBrowser() && isElementFullscreenSupported()) {
        try {
          await requestFullscreen(tile);
          return;
        } catch {
          // Fall back to Safari's native video fullscreen.
        }
      }

      try {
        await requestVideoFullscreen(sourceVideo);
        return;
      } catch (caught) {
        console.warn("Could not enter fullscreen video mode on iOS/iPadOS", caught);
      }
      return;
    }

    // Chromium browsers (including Edge and Brave) and Firefox can render a
    // second video for the same WebRTC stream black in fullscreen. Keep the
    // active tile and its original video element in fullscreen on those engines.
    if ((isChromiumBrowser() || /Firefox\//.test(navigator.userAgent)) && isElementFullscreenSupported()) {
      try {
        await requestFullscreen(tile);
        return;
      } catch {
        try {
          await requestVideoFullscreen(sourceVideo);
          return;
        } catch {
          // Continue to the shared cinema fallback if native video fullscreen is unavailable.
        }
      }
    }

    if (!isElementFullscreenSupported()) {
      try {
        await requestVideoFullscreen(sourceVideo);
      } catch (caught) {
        console.warn("Could not enter fullscreen video mode", caught);
      }
      return;
    }

    if (!cinemaRef.current) return;

    const selectedPeer = activeSharers.find((peer) => peer.id === tile.dataset.peerId);
    const selectedStream = sourceVideo.srcObject as MediaStream | null;
    if (selectedPeer?.streamId && selectedStream) {
      setCinemaScreenOverride({
        stream: selectedStream,
        peerId: selectedPeer.id,
        streamId: selectedPeer.streamId,
        name: selectedPeer.name,
      });
    }
    if (cinemaVideoRef.current) {
      cinemaVideoRef.current.volume = volume;
      cinemaVideoRef.current.muted = muted || cinemaAudioBlocked;
      cinemaVideoRef.current.srcObject = selectedStream ?? cinemaStream;
    }

    try {
      await requestFullscreen(cinemaRef.current);
    } catch {
      if (cinemaVideoRef.current) cinemaVideoRef.current.srcObject = null;
      try {
        await requestVideoFullscreen(sourceVideo);
      } catch (caught) {
        console.warn("Could not enter fullscreen video mode", caught);
      }
    }
  };

  const toggleLocalFullscreen = async (sourceVideo: HTMLVideoElement, tile: HTMLElement) => {
    if (getFullscreenElement()) {
      await exitFullscreen();
      return;
    }

    if (isAppleMobileBrowser()) {
      if (isIPadOSBrowser() && isElementFullscreenSupported()) {
        try {
          await requestFullscreen(tile);
          return;
        } catch {
          // Fall back to Safari's native video fullscreen.
        }
      }

      try {
        await requestVideoFullscreen(sourceVideo);
        return;
      } catch (caught) {
        console.warn("Could not enter fullscreen video mode on iOS/iPadOS", caught);
        return;
      }
    }

    if (isElementFullscreenSupported()) {
      try {
        await requestFullscreen(tile);
        return;
      } catch {
        // Fall back to the native video fullscreen API below.
      }
    }

    try {
      await requestVideoFullscreen(sourceVideo);
    } catch (caught) {
      console.warn("Could not enter fullscreen video mode", caught);
    }
  };

  const toggleStats = () => {
    setStatsEnabled((current) => {
      const next = !current;

      try {
        localStorage.setItem(STATS_STORAGE_KEY, next ? "1" : "0");
      } catch {
        /* Ignore storage failures. */
      }

      return next;
    });
  };

  const changeVolume = (next: number) => {
    setVolume(next);

    try {
      localStorage.setItem(VOLUME_STORAGE_KEY, String(next));
    } catch {
      /* Ignore storage failures. */
    }

    if (next > 0) {
      setMuted(false);

      try {
        localStorage.setItem(MUTED_STORAGE_KEY, "0");
      } catch {
        /* Ignore storage failures. */
      }
    }
  };

  const toggleMute = () => {
    setMuted((current) => {
      const next = !current;

      try {
        localStorage.setItem(MUTED_STORAGE_KEY, next ? "1" : "0");
      } catch {
        /* Ignore storage failures. */
      }

      return next;
    });
  };

  return (
    <section className="stage">
      <ParticipantsPanel
        ref={participantsPanelRef}
        localName={localName}
        localStream={localStream}
        peers={peers}
        focusedPeerId={focusedPeerId}
        subscribedPeerIds={subscribedPeerIds}
        stageSource={mainSource}
        localMicMuted={localMicMuted}
        deafened={deafened}
        voicePlaybackSettings={voicePlaybackSettings}
        screenVolume={volume}
        screenMuted={muted}
        screenHasAudio={cinemaHasAudio}
        speakingPeerIds={speakingPeerIds}
        onFocusPeer={onFocusPeer}
        onStageSourceChange={onStageSourceChange}
        onVoiceVolumeChange={onVoiceVolumeChange}
        onTogglePeerVoiceMute={onTogglePeerVoiceMute}
        onScreenVolumeChange={changeVolume}
        onToggleScreenMute={toggleMute}
        onStopWatchingPeer={onStopWatchingPeer}
        onOpenChange={onParticipantsOpenChange}
      />

      <div className={`video-grid call-canvas ${previewSource ? "has-preview" : ""}`}>
        <div
          ref={participantGridDisplay === "preview" ? previewRef : undefined}
          className={`participant-grid-placement ${participantGridDisplay === "preview" ? "call-stage-preview" : "call-stage-main"} ${showParticipantGrid ? "is-people" : ""} ${participantGridDisplay === "hidden" ? "is-hidden" : ""} ${participantGridDisplay === "preview" && previewPosition.isDragging ? "is-dragging" : ""}`}
          data-corner={participantGridDisplay === "preview" ? previewPosition.corner : undefined}
          {...(participantGridDisplay === "preview" ? previewInteractionProps : {})}
          tabIndex={participantGridDisplay === "preview" && !previewIsFullscreen ? 0 : undefined}
          role={participantGridDisplay === "preview" ? "group" : undefined}
          aria-label={participantGridDisplay === "preview" ? `${previewName} preview. Drag anywhere on the card to move it, click or tap to cycle corners, or focus and use arrow keys.` : undefined}
          aria-keyshortcuts={participantGridDisplay === "preview" ? "ArrowUp ArrowDown ArrowLeft ArrowRight" : undefined}
        >
          <ParticipantsGrid
            displayMode={participantGridDisplay}
            localName={localName}
            localStream={localStream}
            localViewerCount={localViewerCount}
            localMicMuted={localMicMuted}
            peers={peers}
            remoteStreams={remoteStreams}
            remoteConnectionStates={connectionStates}
            remoteStats={remoteStats}
            focusedPeerId={focusedPeerId}
            subscribedPeerIds={subscribedPeerIds}
            focusedStream={focusedStream}
            focusedConnectionState={focusedStreamId ? connectionStates[focusedStreamId] : undefined}
            hideFocusedVideo={isFullscreen}
            focusedStats={statsEnabled && focusedStreamId ? remoteStats[focusedStreamId] ?? null : null}
            volume={volume}
            muted={muted}
            statsEnabled={statsEnabled}
            onVolumeChange={changeVolume}
            onToggleMute={toggleMute}
            onToggleStats={toggleStats}
            onLocalFullscreen={(video, tile) => void toggleLocalFullscreen(video, tile)}
            onRemoteFullscreen={(video, tile) => void toggleFullscreen(video, tile)}
            fullscreenPeerId={fullscreenPeerId}
            speakingPeerIds={speakingPeerIds}
            status={status}
            onFocusPeer={onFocusPeer}
            onFocusLocal={() => onStageSourceChange("local")}
            onOpenParticipants={(returnFocusTo) => participantsPanelRef.current?.open(returnFocusTo)}
            onMinimizeRemote={() => onStageSourceChange("none")}
            onStopWatchingRemote={onStopWatchingRemote}
          />
          {participantGridDisplay === "stage" && focusedPeer && !focusedStream && (
            <div className="participant-stage-loading">
              <div className="empty-stage">
                <div className="screen-outline"><ScreenIcon size={38} /><span className="scan-line" /></div>
                <h2>{emptyTitle}</h2>
                {emptyMessage && <p>{emptyMessage}</p>}
                {status === "disconnected" && <button className="leave-button empty-leave-button" type="button" onClick={onLeaveDisconnected}>Leave room</button>}
              </div>
              <button type="button" className="empty-stop-watching icon-button" onClick={() => onStopWatchingRemote()} title={`Stop watching ${focusedPeer.name}'s screen`} aria-label={`Stop watching ${focusedPeer.name}'s screen`}><CloseIcon /></button>
            </div>
          )}
          {participantGridDisplay === "preview" && focusedPeer && !focusedStream && (
            <>
              <div className="preview-wait" role="status">
                <ScreenIcon size={18} />
                <span>Connecting to {focusedPeer.name}'s screen…</span>
              </div>
              <button type="button" className="preview-stop-watching icon-button" onClick={() => onStopWatchingRemote()} title={`Stop watching ${focusedPeer.name}'s screen`} aria-label={`Stop watching ${focusedPeer.name}'s screen`}><CloseIcon /></button>
            </>
          )}
          {participantGridDisplay === "preview" && <span className="sr-only" role="status" aria-live="polite">{previewPosition.positionAnnouncement}</span>}
        </div>

        {mainSource === "local" && localStream && (
          <div className="call-stage-main local-stage-placement">
            <VideoTile
              key="local-stage"
              stream={localStream}
              name={localName}
              local
              viewerCount={localViewerCount}
              qualityLabel={localQuality}
              outboundStats={localOutboundStats}
              statsEnabled={statsEnabled}
              fullscreenId="local"
              isFullscreen={fullscreenPeerId === "local"}
              onToggleStats={toggleStats}
              onFullscreen={(video, tile) => void toggleLocalFullscreen(video, tile)}
              onMinimize={() => onStageSourceChange("none")}
            />
          </div>
        )}

        {previewSource === "local" && localStream && (
          <div
            ref={previewRef}
            className={`call-stage-preview local-preview ${previewPosition.isDragging ? "is-dragging" : ""}`}
            data-corner={previewPosition.corner}
            key="local-preview"
            {...previewInteractionProps}
            tabIndex={previewIsFullscreen ? undefined : 0}
            role="group"
            aria-label={`${previewName} preview. Drag anywhere on the card to move it, click or tap to cycle corners, or focus and use arrow keys.`}
            aria-keyshortcuts="ArrowUp ArrowDown ArrowLeft ArrowRight"
          >
            <VideoTile
              key="local-preview"
              stream={localStream}
              name={localName}
              local
              viewerCount={localViewerCount}
              qualityLabel={localQuality}
              outboundStats={localOutboundStats}
              statsEnabled={statsEnabled}
              fullscreenId="local"
              isFullscreen={fullscreenPeerId === "local"}
              variant="preview"
              onToggleStats={toggleStats}
              onFullscreen={(video, tile) => void toggleLocalFullscreen(video, tile)}
            />
            <span className="sr-only" role="status" aria-live="polite">{previewPosition.positionAnnouncement}</span>
          </div>
        )}
      </div>
      <div
        className={`cinema ${isFullscreen && !showCinemaControls ? "controls-hidden" : ""}`}
        ref={cinemaRef}
        onPointerMove={(event) => {
          if (event.pointerType !== "touch") revealCinemaControls();
        }}
        onPointerDown={(event) => {
          if (event.pointerType !== "touch") return;
          if (event.target instanceof Element && event.target.closest("button, input")) {
            revealCinemaControls();
          } else {
            setShowCinemaControls((visible) => !visible);
            clearCinemaControlsTimer();
          }
        }}
      >
        <video ref={cinemaVideoRef} autoPlay playsInline />
        {isFullscreen && cinemaStream && (
          <VideoLoadingOverlay
            phase={cinemaPlaybackPhase}
            connectionState={cinemaConnectionState}
            playbackBlocked={cinemaPlaybackBlocked}
            onRetryPlayback={() => void retryCinemaPlayback()}
          />
        )}
        {cinemaHasAudio && cinemaAudioBlocked && !muted && (
          <button type="button" className="audio-playback-action" onClick={() => void hearCinemaAudio()}>
            Tap to hear shared audio
          </button>
        )}
        <div className="cinema-meta">
          <span className="live-dot" />
          <strong>{cinemaName ? `${cinemaName}'s screen` : "Screen"}</strong>
          <small>Press Esc to exit</small>
        </div>
        {statsEnabled && cinemaStats && <StreamStats stats={cinemaStats} />}
        <div className="cinema-controls">
          <StatsButton statsEnabled={statsEnabled} toggleStats={toggleStats} />
          <VolumeControl
            volume={volume}
            muted={muted}
            disabled={!cinemaHasAudio}
            onVolumeChange={changeVolume}
            onToggleMute={toggleMute}
          />
          <button type="button" className="icon-button" onClick={() => void exitFullscreen()} title="Exit fullscreen" aria-label="Exit fullscreen">
            <FullscreenExitIcon />
          </button>
        </div>
      </div>
    </section>
  );
}
