#!/usr/bin/env node

/**
 * Zoom RTMS → downstream WebSocket captions bridge (v5).
 * Webhook + RTMS transcript only; no audio/video persistence.
 */

import rtms from "@zoom/rtms";
import { config } from "dotenv";
import WebSocket from "ws";
import { inferCaptionFinalFromRtms, getMinFinalCharsFromEnv } from "./caption-final.js";

config();

const CAPTIONS_WS = process.env.CAPTIONS_WS || process.env.CAPTIONS_WS_URL;
if (!CAPTIONS_WS || !String(CAPTIONS_WS).trim()) {
  console.error("❌ CAPTIONS_WS (or CAPTIONS_WS_URL) is required. Example: ws://host.docker.internal:9999");
  process.exit(1);
}

const RECONNECT_MS = Math.max(
  500,
  parseInt(process.env.CAPTIONS_RECONNECT_MS || "3000", 10) || 3000,
);

let downstreamWs = null;
let reconnectTimer = null;

function scheduleReconnect() {
  if (reconnectTimer) return;
  reconnectTimer = setTimeout(() => {
    reconnectTimer = null;
    connectDownstream();
  }, RECONNECT_MS);
}

function connectDownstream() {
  try {
    downstreamWs = new WebSocket(CAPTIONS_WS);
    downstreamWs.on("open", () => console.log("🔗 Connected to downstream captions WS"));
    downstreamWs.on("close", (code, reason) => {
      console.warn(`🔌 Downstream captions WS closed: code=${code} reason=${reason || ""}`);
      downstreamWs = null;
      scheduleReconnect();
    });
    downstreamWs.on("error", (error) => {
      console.warn(`⚠️ downstream captions WS error: ${error.message}`);
      downstreamWs = null;
      scheduleReconnect();
    });
  } catch (error) {
    console.warn(`⚠️ downstream captions WS connect failed: ${error.message}`);
    scheduleReconnect();
  }
}

connectDownstream();

const minFinalChars = getMinFinalCharsFromEnv();

/** Mixed transcript stream may omit userName; RTMS active speaker fills the gap. */
let activeSpeaker = { userId: null, userName: "Unknown" };

const activeSessions = new Map();

function formatTime(timestamp) {
  let ts = Number(timestamp);
  if (!Number.isFinite(ts) || ts <= 0) {
    ts = Date.now();
  } else if (ts > 1e17) {
    // nanoseconds -> milliseconds
    ts = ts / 1e6;
  } else if (ts > 1e14) {
    // microseconds -> milliseconds
    ts = ts / 1000;
  } else if (ts < 1e12) {
    // seconds -> milliseconds
    ts = ts * 1000;
  }
  const date = new Date(ts);
  return date.toLocaleTimeString("en-US", {
    hour12: false,
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
  });
}

function createSession(meetingUuid) {
  const sessionId = Date.now().toString(36);
  const session = {
    id: sessionId,
    meetingUuid,
    startTime: new Date(),
    transcripts: [],
    captionDropCount: 0,
  };
  activeSessions.set(meetingUuid, session);
  console.log(`\n${"=".repeat(60)}`);
  console.log(`📝 New session: ${sessionId}`);
  console.log(`   Meeting UUID: ${meetingUuid}`);
  console.log(`${"=".repeat(60)}\n`);
  return session;
}

function closeSession(meetingUuid, reason) {
  const session = activeSessions.get(meetingUuid);
  if (!session) return;

  console.log(`\n${"=".repeat(60)}`);
  console.log(`🔚 Session ended: ${session.id}`);
  console.log(`   Reason: ${reason}`);
  console.log(
    `   Duration: ${((Date.now() - session.startTime.getTime()) / 1000).toFixed(1)}s`,
  );
  console.log(`   Transcripts received: ${session.transcripts.length}`);
  console.log(`   Captions dropped (downstream not ready): ${session.captionDropCount}`);
  console.log(`${"=".repeat(60)}\n`);

  activeSessions.delete(meetingUuid);
}

// ============================================================
// RTMS Event Handlers
// ============================================================

rtms.onWebhookEvent(({ event, payload }) => {
  console.log(`\n🔔 Webhook event received: ${event}`);

  if (event !== "meeting.rtms_started") {
    console.log(`   (Ignoring non-RTMS event)`);
    return;
  }

  const meetingUuid = payload.meeting_uuid;
  console.log(`   Meeting UUID: ${meetingUuid}`);
  console.log(`   Stream ID: ${payload.rtms_stream_id}`);

  const session = createSession(meetingUuid);
  const client = new rtms.Client();
  session.client = client;
  let audioFrameCount = 0;
  let rawEventCount = 0;

  client.onActiveSpeakerEvent?.((_timestamp, userId, userName) => {
    activeSpeaker = { userId, userName: userName || "Unknown" };
    console.log(`🗣️  Active speaker changed: ${userName} (ID: ${userId})`);
  });

  const transcriptCallbackRegistered = client.onTranscriptData((data, _size, timestamp, metadata) => {
    let text;
    try {
      text =
        typeof data === "string"
          ? data
          : Buffer.isBuffer(data)
            ? data.toString("utf-8")
            : new TextDecoder().decode(data);
    } catch {
      text = String(data);
    }

    const speaker = metadata?.userName || activeSpeaker.userName || "Unknown";
    const timeStr = formatTime(timestamp);

    let displayText = text;
    let parsedTranscript = null;
    try {
      const parsed = JSON.parse(text);
      parsedTranscript = parsed;
      if (parsed && typeof parsed === "object" && parsed.text) {
        displayText = parsed.text;
      }
    } catch {
      // Not JSON
    }

    const captionIsFinal = inferCaptionFinalFromRtms(
      parsedTranscript,
      displayText,
      minFinalChars,
    );

    session.transcripts.push({ time: timeStr, speaker, text: displayText });
    console.log(`📝 [${timeStr}] ${speaker}: ${displayText}`);

    if (downstreamWs && downstreamWs.readyState === WebSocket.OPEN) {
      const uid = metadata?.userId;
      downstreamWs.send(
        JSON.stringify({
          type: "caption",
          meeting_uuid: meetingUuid,
          text: displayText,
          speaker,
          timestamp: timeStr,
          is_final: captionIsFinal,
          ...(uid !== undefined && uid !== null ? { user_id: uid } : {}),
        }),
      );
    } else {
      session.captionDropCount += 1;
      const n = session.captionDropCount;
      if (n <= 5 || n % 40 === 0) {
        console.warn(
          `⚠️ downstream captions WS not OPEN — dropped caption #${n}: "${String(displayText).slice(0, 80)}"`,
        );
      }
    }
  });
  console.log(`🧩 onTranscriptData registered → ${transcriptCallbackRegistered}`);

  const rawEventRegistered = client.onEventEx?.((eventData) => {
    rawEventCount += 1;
    if (rawEventCount <= 10) {
      console.log(`🧪 RTMS raw event #${rawEventCount}: ${String(eventData).slice(0, 500)}`);
    }
  });
  console.log(`🧩 onEventEx registered → ${rawEventRegistered}`);

  client.onJoinConfirm?.((reason) => {
    console.log(`\n✅ Successfully joined RTMS stream!`);
    console.log(`   Reason: ${reason}`);
    console.log(`   Waiting for transcript data...\n`);
  });

  client.onSessionUpdate?.((update) => {
    console.log(`📊 Session update:`, JSON.stringify(update, null, 2));
  });

  client.onParticipantJoin?.((participant) => {
    const name = participant?.userName || participant?.name || "Unknown";
    console.log(`👋 Participant joined: ${name}`);
  });

  client.onParticipantLeave?.((participant) => {
    const name = participant?.userName || participant?.name || "Unknown";
    console.log(`👋 Participant left: ${name}`);
  });

  client.onLeave?.((reason) => {
    console.log(`\n🚪 Left RTMS stream. Reason: ${reason}`);
    closeSession(meetingUuid, reason || "client left");
  });

  client.onError?.((error) => {
    console.error(`\n❌ RTMS Error:`, error);
  });

  // Keep the SDK on its default media config path. The official quickstart only
  // registers callbacks before join(); adding explicit params can result in a
  // successful join with no media frames on some SDK/app combinations.
  const audioCallbackRegistered = client.onAudioData?.((_data, size, timestamp, metadata) => {
    audioFrameCount += 1;
    if (audioFrameCount === 1) {
      console.log(
        `🎧 First audio frame received: size=${size}, ts=${timestamp}, user=${metadata?.userName || "mixed"}`,
      );
    }
  });
  console.log(`🧩 onAudioData registered → ${audioCallbackRegistered}`);

  console.log(`\n🔗 Connecting to RTMS stream...`);
  client.join(payload);
});

// ============================================================
// Startup
// ============================================================

const port = process.env.ZM_RTMS_PORT || 8080;
const webhookPath = process.env.ZM_RTMS_PATH || "/webhook";

console.log(`
${"=".repeat(60)}
🚀 Zoom RTMS Captions Bridge (v5)
${"=".repeat(60)}

Configuration:
  Webhook endpoint: http://localhost:${port}${webhookPath}
  Downstream WS:    ${CAPTIONS_WS}
  Log level:        ${process.env.ZM_RTMS_LOG_LEVEL || "debug"}

Status:
  ✅ Webhook server is running
  ⏳ Waiting for RTMS events from Zoom...

💡 Expose this server to the internet for Zoom webhooks:
   npx localtunnel --port ${port}
   or: ngrok http ${port}

   Then set the webhook URL in your Zoom App:
   https://<your-tunnel-url>${webhookPath}

${"=".repeat(60)}
`);

function shutdownAll(reason) {
  console.log(`\n\n🛑 Shutting down (${reason})...`);
  for (const uuid of [...activeSessions.keys()]) {
    closeSession(uuid, reason);
  }
  process.exit(0);
}

process.on("SIGINT", () => shutdownAll("SIGINT"));
process.on("SIGTERM", () => shutdownAll("SIGTERM"));
