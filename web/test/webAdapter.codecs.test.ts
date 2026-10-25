import assert from "node:assert/strict";
import test from "node:test";
import { selectScreenSenderCodecs, webAdapter } from "../src/platform/webAdapter";

const codecs = [
  { mimeType: "video/VP8", clockRate: 90000 },
  { mimeType: "video/H264", clockRate: 90000, sdpFmtpLine: "profile-level-id=42e01f" },
  { mimeType: "video/H264", clockRate: 90000, sdpFmtpLine: "profile-level-id=640c1f" },
  { mimeType: "video/VP9", clockRate: 90000 },
  { mimeType: "video/rtx", clockRate: 90000 },
  { mimeType: "video/red", clockRate: 90000 },
  { mimeType: "video/ulpfec", clockRate: 90000 },
] as Parameters<typeof selectScreenSenderCodecs>[0];

test("manual web codec choices offer only that primary codec and repair codecs", () => {
  assert.deepEqual(selectScreenSenderCodecs(codecs, "H264").map((codec) => codec.mimeType), [
    "video/H264", "video/H264", "video/rtx", "video/red", "video/ulpfec",
  ]);
  assert.deepEqual(selectScreenSenderCodecs(codecs, "AV1"), []);
  assert.deepEqual(selectScreenSenderCodecs([
    { mimeType: "video/AV1X", clockRate: 90000 },
    { mimeType: "video/VP8", clockRate: 90000 },
  ], "AV1").map((codec) => codec.mimeType), ["video/AV1X"]);
});

test("web adapter uses manual sender choice instead of overwriting it with receiver preferences", async () => {
  const senderPreferences: string[][] = [];
  const transceiver = {
    sender: { track: { kind: "video" } },
    receiver: { track: { kind: "video" } },
    setCodecPreferences: (preferred: Parameters<typeof selectScreenSenderCodecs>[0]) => {
      senderPreferences.push(preferred.map((codec) => codec.mimeType));
    },
  };
  const originalSender = globalThis.RTCRtpSender;
  const originalConnection = globalThis.RTCPeerConnection;
  const originalNavigator = globalThis.navigator;

  try {
    Object.defineProperty(globalThis, "RTCRtpSender", {
      configurable: true,
      value: { getCapabilities: () => ({ codecs }) },
    });
    Object.defineProperty(globalThis, "RTCPeerConnection", {
      configurable: true,
      value: class { getTransceivers() { return [transceiver]; } },
    });
    Object.defineProperty(globalThis, "navigator", {
      configurable: true,
      value: { userAgent: "Mozilla/5.0 (iPhone) AppleWebKit Safari" },
    });

    const connection = new RTCPeerConnection();
    await webAdapter.configureVideoCodecs?.(connection as never, {
      screenPublisherConnectionCount: 1,
      preferredCodec: "H264",
    });
    assert.equal(senderPreferences.length, 1);
    assert.deepEqual(senderPreferences[0], [
      "video/H264", "video/H264", "video/rtx", "video/red", "video/ulpfec",
    ]);
    await assert.rejects(
      () => webAdapter.configureVideoCodecs!(connection as never, {
        screenPublisherConnectionCount: 1,
        preferredCodec: "AV1",
      }),
      /unavailable/,
    );
  } finally {
    Object.defineProperty(globalThis, "RTCRtpSender", { configurable: true, value: originalSender });
    Object.defineProperty(globalThis, "RTCPeerConnection", { configurable: true, value: originalConnection });
    Object.defineProperty(globalThis, "navigator", { configurable: true, value: originalNavigator });
  }
});

test("Auto prioritizes detected hardware-efficient codecs while retaining fallbacks", () => {
  const hardware = { H264: false, VP8: false, VP9: true, AV1: false, HEVC: false };
  assert.deepEqual(selectScreenSenderCodecs(codecs, "auto", hardware).map((codec) => codec.mimeType), [
    "video/VP9", "video/H264", "video/H264", "video/VP8", "video/rtx", "video/red", "video/ulpfec",
  ]);
});
