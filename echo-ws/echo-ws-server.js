#!/usr/bin/env node
/**
 * echo-ws-server.js — 测试用 WebSocket Server
 *
 * 监听 9999 端口，等待 v5 captions-bridge 连进来推字幕。
 * 每收到一条 caption 就打印到终端；is_final=true 的整句高亮显示。
 *
 * 用法：
 *   node echo-ws-server.js          # 默认 9999
 *   PORT=8888 node echo-ws-server.js
 *
 * .env 里把 CAPTIONS_WS 指过来：
 *   CAPTIONS_WS=ws://host.docker.internal:9999
 */

import { WebSocketServer } from "ws";

const PORT = parseInt(process.env.PORT || "9999", 10);

const wss = new WebSocketServer({ port: PORT });

console.log(`🟢 Echo WS server listening on ws://0.0.0.0:${PORT}`);
console.log(`   Set in .env: CAPTIONS_WS=ws://host.docker.internal:${PORT}`);
console.log(`   Waiting for v5 captions-bridge to connect...\n`);

wss.on("connection", (ws, req) => {
  const from = req.socket.remoteAddress;
  console.log(`🔗 Connected: ${from}`);

  ws.on("message", (raw) => {
    let msg;
    try {
      msg = JSON.parse(raw.toString());
    } catch {
      console.log(`[RAW] ${raw}`);
      return;
    }

    if (msg.type === "caption") {
      const prefix = msg.is_final ? "✅ FINAL" : "   inter";
      console.log(`${prefix} [${msg.timestamp}] ${msg.speaker}: ${msg.text}`);
    } else {
      console.log(`[${msg.type}]`, JSON.stringify(msg));
    }
  });

  ws.on("close", () => console.log(`🔌 Disconnected: ${from}`));
  ws.on("error", (e) => console.error(`❌ Error: ${e.message}`));
});
