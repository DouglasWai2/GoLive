import { useEffect, useRef, useState } from "react";
import { useRoom } from "../hooks/useRoom";
import type { ShareSettings } from "@golive/core";
import { formatBitrate, formatResolution } from "@golive/core";
import type { CallStageSource, VoicePlaybackSettings } from "../types";
import { RoomHeader } from "./room/RoomHeader";
import { ErrorBanner } from "./room/ErrorBanner";
import { VideoStage } from "./room/VideoStage";
import { ControlDock } from "./room/ControlDock";
import type { ParticipantsPanelHandle } from "./room/ParticipantsPanel";
import { VoiceAudio } from "./room/VoiceAudio";
import { useSpeakingPeers } from "../hooks/useSpeakingPeers";
import { playNotificationSound } from "../utils/notificationSounds";

const DEFAULT_VOICE_PLAYBACK_SETTINGS: VoicePlaybackSettings = { volume: 1, muted: false };

type RoomProps = {
  roomId: string;
  name: string;
  token: string;
  onLeave: () => void;
  onLeaveDisconnected: () => void;
  onSessionRejected?: () => void;
  onSessionReplaced?: () => void;
};

export function Room({
  roomId,
  name,
  token,
  onLeave,
  onLeaveDisconnected,
  onSessionRejected,
  onSessionReplaced,
}: RoomProps) {
  const room = useRoom(roomId, name, token, onSessionRejected, onSessionReplaced);
  const [displayName, setDisplayName] = useState(name);
  const [participantsOpen, setParticipantsOpen] = useState(false);
  const participantsPanelRef = useRef<ParticipantsPanelHandle>(null);
  const [shareSettings, setShareSettings] = useState<ShareSettings | null>(null);
  const [deafened, setDeafened] = useState(false);
  const [globalVoiceVolume, setGlobalVoiceVolume] = useState(1);
  const [focusedPeerId, setFocusedPeerId] = useState<string | null>(null);
  const [subscribedPeerIds, setSubscribedPeerIds] = useState<string[]>([]);
  const [stageSource, setStageSource] = useState<CallStageSource>("none");
  const [voicePlaybackSettings, setVoicePlaybackSettings] = useState<Record<string, VoicePlaybackSettings>>({});
  const speakingPeerIds = useSpeakingPeers(room.microphoneStream, room.remoteVoiceStreams);

  useEffect(() => {
    const activeSharerIds = new Set(
      room.peers
        .filter((peer) => peer.sharing && peer.streamId)
        .map((peer) => peer.id),
    );
    setSubscribedPeerIds((current) => {
      const next = current.filter((peerId) => activeSharerIds.has(peerId));
      return next.length === current.length ? current : next;
    });
    if (focusedPeerId && !activeSharerIds.has(focusedPeerId)) {
      setFocusedPeerId(null);
    }
  }, [focusedPeerId, room.peers]);

  useEffect(() => {
    const activeSharerIds = new Set(
      room.peers
        .filter((peer) => peer.sharing && peer.streamId)
        .map((peer) => peer.id),
    );
    room.setScreenSubscriptions(subscribedPeerIds.filter((peerId) => activeSharerIds.has(peerId)));
  }, [room.peers, room.setScreenSubscriptions, subscribedPeerIds]);

  useEffect(() => {
    const activePeerIds = new Set(room.peers.map((peer) => peer.id));
    setVoicePlaybackSettings((current) => {
      if (!Object.keys(current).some((peerId) => !activePeerIds.has(peerId))) return current;
      return Object.fromEntries(
        Object.entries(current).filter(([peerId]) => activePeerIds.has(peerId)),
      );
    });
  }, [room.peers]);

  useEffect(() => {
    const updateName = (event: StorageEvent) => {
      if (event.key === "golive-name" && event.newValue?.trim()) setDisplayName(event.newValue);
    };
    window.addEventListener("storage", updateName);
    return () => window.removeEventListener("storage", updateName);
  }, []);

  const startShare = (settings: ShareSettings) => {
    setShareSettings(settings);
    room.startSharing(settings);
  };

  const stopShare = () => {
    setShareSettings(null);
    room.stopSharing();
  };

  const focusPeer = (peerId: string) => {
    setSubscribedPeerIds((current) => current.includes(peerId) ? current : [...current, peerId]);
    setFocusedPeerId(peerId);
    setStageSource("remote");
  };

  const stopWatchingPeer = (peerId: string) => {
    setSubscribedPeerIds((current) => current.filter((subscribedPeerId) => subscribedPeerId !== peerId));
    if (peerId === focusedPeerId) {
      setFocusedPeerId(null);
      if (stageSource === "remote") setStageSource("none");
    }
  };

  const stopWatchingRemote = () => {
    if (focusedPeerId) stopWatchingPeer(focusedPeerId);
  };

  const changeVoiceVolume = (peerId: string, volume: number) => {
    setVoicePlaybackSettings((current) => {
      const previous = current[peerId] ?? DEFAULT_VOICE_PLAYBACK_SETTINGS;
      return {
        ...current,
        [peerId]: { volume, muted: volume > 0 ? false : previous.muted },
      };
    });
  };

  const togglePeerVoiceMute = (peerId: string) => {
    setVoicePlaybackSettings((current) => {
      const previous = current[peerId] ?? DEFAULT_VOICE_PLAYBACK_SETTINGS;
      return { ...current, [peerId]: { ...previous, muted: !previous.muted } };
    });
  };

  const toggleDeafen = () => {
    const nextDeafened = !deafened;
    setDeafened(nextDeafened);
    playNotificationSound(nextDeafened ? "deafen" : "undeafen");
  };

  const localQuality =
    room.localStream && shareSettings
      ? `${formatResolution(shareSettings.width, shareSettings.height)} · ${shareSettings.frameRate} fps · ${formatBitrate(shareSettings.maxBitrate)} · ${room.localStream.getAudioTracks().length > 0 ? "Audio on" : "No audio"}`
      : null;

  return (
    <main className="room-shell">
      <RoomHeader roomId={roomId} token={token} status={room.status} />

      {room.error && (
        <ErrorBanner message={room.error} onDismiss={() => room.setError("")} />
      )}

      <VideoStage
        participantsPanelRef={participantsPanelRef}
        onParticipantsOpenChange={setParticipantsOpen}
        localStream={room.localStream}
        localViewerCount={room.localViewerCount}
        peers={room.peers}
        focusedPeerId={focusedPeerId}
        subscribedPeerIds={subscribedPeerIds}
        onFocusPeer={focusPeer}
        onStopWatchingRemote={stopWatchingRemote}
        onStopWatchingPeer={stopWatchingPeer}
        stageSource={stageSource}
        onStageSourceChange={setStageSource}
        remoteStreams={room.remoteStreams}
        connectionStates={room.connectionStates}
        remoteStats={room.remoteStats}
        outboundStats={room.outboundStats}
        localQuality={localQuality}
        localName={displayName}
        status={room.status}
        localMicMuted={room.voiceState.micMuted}
        deafened={deafened}
        voicePlaybackSettings={voicePlaybackSettings}
        speakingPeerIds={speakingPeerIds}
        onVoiceVolumeChange={changeVoiceVolume}
        onTogglePeerVoiceMute={togglePeerVoiceMute}
        onLeaveDisconnected={onLeaveDisconnected}
      />

      <VoiceAudio streams={room.remoteVoiceStreams} deafened={deafened} globalVolume={globalVoiceVolume} settings={voicePlaybackSettings} />

      <ControlDock
        name={displayName}
        participantsCount={room.peers.length + 1}
        participantsOpen={participantsOpen}
        onOpenParticipants={(returnFocusTo) => participantsPanelRef.current?.open(returnFocusTo)}
        status={room.status}
        localStream={room.localStream}
        isStartingShare={room.isStartingShare}
        voiceState={room.voiceState}
        deafened={deafened}
        globalVoiceVolume={globalVoiceVolume}
        onGlobalVoiceVolumeChange={setGlobalVoiceVolume}
        onStartShare={startShare}
        onStopShare={stopShare}
        onSetMicrophoneMuted={(muted) => void room.setMicrophoneMuted(muted)}
        onToggleDeafen={toggleDeafen}
        onLeave={onLeave}
      />
    </main>
  );
}
