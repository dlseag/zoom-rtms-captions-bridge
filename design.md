# v5 — Zoom RTMS Captions Bridge（独立字幕桥）

> 把 v4 `rtms-server` 里的"字幕推送"模块独立成一个**最小、可复用、零业务耦合**的项目。
> 任何下游服务只要起一个 WebSocket server 等着接收，就能用上 Zoom 实时字幕。

**Owner**: David
**Status**: Implemented v0.1 (2026-05-12)
**Replaces / Forks from**: `docker/version4/rtms-server/`

---

## 1. 目标 & 非目标

### 1.1 目标（v0.1 必须做到）

- ✅ **独立可启动**：单一目录、单一 `docker-compose.yml`、零依赖 v4 其他服务
- ✅ **契约固定**：对外只发一种 JSON 消息，字段格式与 v4 现状**完全兼容**（不改 captions-server）
- ✅ **下游可换**：把 `CAPTIONS_WS` 指向任意 WS server（同事的、客户的、本地的）即可，**不改一行代码**
- ✅ **5 分钟跑通**：拷一份 README 给同事，他能在 5 分钟内起一个 echo server 收到字幕

### 1.2 非目标（v0.1 明确不做）

- ❌ 音频归档（PCM/WAV 落盘）
- ❌ 转写文件落盘（transcript .txt）
- ❌ wake_asr / correction_asr / deepgram-asr 任何音频桥接
- ❌ Active speaker 推断 / 多流复杂度
- ❌ 视频流处理
- ❌ 鉴权 / 历史回放 / 多下游 fan-out（→ v0.2 再说）
- ❌ 自动隧道（cloudflared/ngrok 由用户自行管理）

**铁律**：v5 只做一件事——**把 Zoom RTMS 字幕原样转成 JSON 推到下游 WS**。任何额外功能延后到 v0.2+ 评估。

---

## 2. 架构对比

### 2.1 v4 现状（耦合严重）

```
                                ┌─────────── audio.pcm 归档
                                │
                                ├─→ wake_asr (8768)
Zoom RTMS ──→ rtms-server ──────┼─→ correction_asr/deepgram-asr (8779)
                  │             │
                  │             ├─→ transcript.txt 归档
                  │             │
                  │             └─→ captions-server (8777) ←─── 字幕（本文要抽的）
                  │
                  └─ active speaker 跟踪 / 帧大小诊断 / setAudioParams
```

**问题**：`server.js` 一个文件 574 行，混了 5 条业务线。给别人用就得带上整套 v4。

### 2.2 v5 目标（极简）

```
Zoom RTMS  ──→  v5 captions-bridge  ──→  ws://任意下游
                (~260 行 server.js)
```

**核心抽象**：v5 = `Zoom Webhook` + `RTMS Transcript Handler` + `WS Client (push)`，仅此而已。

---

## 3. 对外契约（🔒 Locked Contract）

### 3.1 角色 & 端口

| 角色 | 谁起 | 协议 | 默认端口 |
|---|---|---|---|
| Zoom Webhook 入口 | v5 监听 | HTTP POST | `8081`（可改） |
| 下游字幕接收方 | **下游起** WS Server | WebSocket | 由 `CAPTIONS_WS` 指定，**默认无默认值**（必填） |

> ⚠️ 与 v4 的差异：v5 **不再 fallback 到 `ws://localhost:8767`**——必须显式配置。理由：v5 是给别人用的，"localhost:8767"没意义，强制让用户思考下游地址。

### 3.2 消息格式（每条字幕一条 JSON）

```json
{
  "type": "caption",
  "meeting_uuid": "abc==",
  "text": "Hello, can you hear me?",
  "speaker": "David Zheng",
  "timestamp": "10:23:45",
  "is_final": true,
  "user_id": 12345
}
```

| 字段 | 类型 | 必填 | 说明 |
|---|---|---|---|
| `type` | string | ✅ | **永远是 `"caption"`**（占位，给未来 `"session_start"` / `"heartbeat"` 留口子） |
| `meeting_uuid` | string | ✅ | Zoom 会议 UUID（base64） |
| `text` | string | ✅ | 字幕原文 |
| `speaker` | string | ✅ | 说话人名，没有时为 `"Unknown"` |
| `timestamp` | string | ✅ | **本地时间 `HH:MM:SS`**，无时区 |
| `is_final` | boolean | ✅ | `true`=整句结束；`false`=interim |
| `user_id` | number | ❌ | Zoom 内部 user id，metadata 没带就不带这字段 |

**`is_final` 推断逻辑**（沿用 v4 启发式，line 49-75）：

1. 优先：SDK JSON 里的 `is_final` / `isFinal` / `final` / `type:"final"|"interim"`
2. 兜底：句末有 `.?!。？！` → `true`；长度 ≥ 24 字符 → `true`；否则 `false`
3. 阈值由 `RTMS_CAPTION_MIN_FINAL_CHARS` env 控制（默认 24）

### 3.3 连接行为

- v5 是 **WS Client**（主动 `new WebSocket(url)`）
- 启动时连不上 → **每 3 秒重试**
- 中途下游崩了 → 同样 3 秒重试
- 重试期间字幕 **直接丢弃**，仅打印 `⚠️ captions bridge not OPEN — dropped #N` 到 stderr
- **没有缓冲、没有重发**（v0.1 明确不做）

### 3.4 下游消费者最小代码（README 里给的样板）

**Node.js**（推荐）：

```js
import { WebSocketServer } from "ws";
const wss = new WebSocketServer({ port: 9999 });
wss.on("connection", (ws) => {
  console.log("v5 connected");
  ws.on("message", (raw) => {
    const m = JSON.parse(raw.toString());
    if (m.type === "caption" && m.is_final) {
      console.log(`[${m.timestamp}] ${m.speaker}: ${m.text}`);
    }
  });
});
```

**Python**：

```python
import asyncio, json, websockets

async def handler(ws):
    async for raw in ws:
        m = json.loads(raw)
        if m["type"] == "caption" and m["is_final"]:
            print(f"[{m['timestamp']}] {m['speaker']}: {m['text']}")

async def main():
    async with websockets.serve(handler, "0.0.0.0", 9999):
        await asyncio.Future()

asyncio.run(main())
```

启动 v5 时设置 `CAPTIONS_WS=ws://下游IP:9999`，完事。

---

## 4. 项目结构

```
docker/version5-rtms-only/
├── design.md
├── README.md
├── docker-compose.yml
├── .env.example
├── .gitignore
├── scripts/
│   ├── up.sh
│   ├── down.sh
│   ├── status.sh
│   ├── get-token.sh
│   └── trigger.sh
└── captions-bridge/
    ├── Dockerfile
    ├── package.json
    ├── package-lock.json
    ├── .dockerignore
    ├── tests/
    │   └── caption-final.test.js
    └── src/
        ├── server.js
        ├── caption-final.js
        ├── get-token.js
        └── start-rtms.js
```

### 4.1 文件来源

| 新文件 | 来源 |
|---|---|
| `src/server.js` | v4 `rtms-server/src/server.js` 精简版（~260 行：webhook + transcript + downstream WS + active speaker）|
| `src/caption-final.js` | v4 line 41-75 的 `inferCaptionFinalFromRtms` 抽出来 |
| `src/start-rtms.js` | v4 同名文件，**原样复制**（无业务变化） |
| `src/get-token.js` | v4 同名 + `listen(0.0.0.0)` 便于 Docker 端口映射 |
| `package.json` | v4 精简脚本 + `npm test` |
| `Dockerfile` | v4 精简（不 COPY `.env`；`EXPOSE 8081 3000`） |

### 4.2 server.js 砍除清单（对照 v4 行号）

| 删除内容 | v4 行号 | 理由 |
|---|---|---|
| `connectWakeAsr()` 全套 | 77-98 | 非核心 |
| `connectCorrectionAsr()` 全套 | 100-121 | 非核心 |
| `AUDIO_DIR` / `TRANSCRIPT_DIR` mkdir | 130-141 | 不落盘 |
| `saveAudio(session)` | 210-230 | 不落盘 |
| `transcriptStream` 写文件 | 186-194, 252-258, 438-440 | 不落盘 |
| `client.setAudioParams()` 块 | 299-318 | v5 未调用（不消费音频；依赖 SDK 默认） |
| `client.onAudioData()` 整个 callback | 327-396 | 不消费音频 |
| 帧大小诊断（`audioFrameCount`/`audioFrameSizes`） | 327-351 | 不消费音频 |
| `client.onVideoData` | 466-479 | 不消费视频 |
| `wakeAudioAccum` / `corrAudioAccum` 字段 | 170-175 | 跟着音频删 |

**剩下保留**：
- `connectDownstream()` + reconnect（原 `connectCaptions()`）
- `client.onActiveSpeakerEvent`（无音频处理；混流转写缺 `userName` 时用 active speaker 兜底，与 v4 行为对齐）
- `inferCaptionFinalFromRtms()` → 提到 `caption-final.js`
- `createSession()` 简化版（只留 `meetingUuid` + `transcripts[]` 计数 + `captionDropCount`）
- `closeSession()` 简化版（不写文件，仅打印统计）
- `rtms.onWebhookEvent()` 主流程
- `client.onTranscriptData()` 整个 callback（line 400-463 的核心 30 行）
- `client.onJoinConfirm` / `onLeave` / `onError` / `onParticipantJoin` / `onParticipantLeave`（仅日志）
- 启动 banner + SIGINT/SIGTERM 优雅关闭

预估：v4 `server.js` 574 行 → v5 `server.js` 约 **260** 行（含 active speaker 兜底与日志 handler）。

---

## 5. 配置（env 表）

### 5.1 必填

| 变量 | 说明 | 例子 |
|---|---|---|
| `ZM_RTMS_CLIENT` | Zoom OAuth Client ID | `FGc0WybiQiyQRvjs6Wo6TQ` |
| `ZM_RTMS_SECRET` | Zoom OAuth Client Secret | （🔴 红灯，单独评审） |
| `CAPTIONS_WS` | 下游 WS 地址，**v5 强制必填** | `ws://localhost:9999` |

### 5.2 选填

| 变量 | 默认 | 说明 |
|---|---|---|
| `ZM_RTMS_PORT` | `8081` | Webhook 监听端口 |
| `ZM_RTMS_PATH` | `/webhook` | Webhook 路径 |
| `ZM_RTMS_LOG_LEVEL` | `info` | SDK 日志等级 |
| `RTMS_CAPTION_MIN_FINAL_CHARS` | `24` | is_final 启发式阈值 |
| `CAPTIONS_RECONNECT_MS` | `3000` | 下游重连间隔 |

### 5.3 v4 → v5 配置删除清单

```diff
- ASR_CORRECTION_ENABLED
- ASR_CORRECTION_WS
- WAKE_ASR_ENABLED
- WAKE_ASR_WS_URL
- AUDIO_OUTPUT_DIR
- TRANSCRIPT_OUTPUT_DIR
```

---

## 6. Docker 编排

### 6.1 docker-compose.yml（单服务）

```yaml
name: rtms-captions-v5
services:
  captions-bridge:
    build: ./captions-bridge
    container_name: rtms-captions-bridge-v5
    ports:
      - "${ZM_RTMS_PORT:-8081}:8081"
      - "${ZOOM_OAUTH_PORT:-3000}:3000"
    environment:
      ZM_RTMS_CLIENT: ${ZM_RTMS_CLIENT:?set in .env}
      ZM_RTMS_SECRET: ${ZM_RTMS_SECRET:?set in .env}
      ZM_RTMS_PORT: "8081"
      ZM_RTMS_PATH: ${ZM_RTMS_PATH:-/webhook}
      CAPTIONS_WS: ${CAPTIONS_WS:?set in .env}
      RTMS_CAPTION_MIN_FINAL_CHARS: ${RTMS_CAPTION_MIN_FINAL_CHARS:-24}
      CAPTIONS_RECONNECT_MS: ${CAPTIONS_RECONNECT_MS:-3000}
    extra_hosts:
      - "host.docker.internal:host-gateway"
    restart: unless-stopped
```

### 6.2 启动方式（与 v4 同思路：shell + token）

**一次性配置**

1. `cp .env.example .env`
2. 填写 `ZM_RTMS_CLIENT`、`ZM_RTMS_SECRET`、`CAPTIONS_WS`（下游 WS URL）
3. 必填：`ZOOM_MEETING_NUMBER`；`ZOOM_TEST_TOKEN` 由 `trigger.sh` OAuth 流程自动写入（也可提前设置跳过 OAuth）

**日常启动（推荐）**

```bash
cd docker/version5-rtms-only
chmod +x scripts/*.sh
./scripts/up.sh          # docker compose up，等待 :8081
./scripts/get-token.sh   # 可选：单独刷新 token（trigger.sh 也会自动触发 OAuth）
./scripts/trigger.sh     # OAuth（若无 token）+ PATCH 启动 RTMS；token 自动写入 .env
./scripts/status.sh
./scripts/down.sh        # 停止
```

`trigger.sh` **含 OAuth**：无 token 时自动走浏览器授权并**写入 `.env`**；有 token 时直接跳过 OAuth 触发 RTMS。与 v4 `trigger.sh` 行为一致。`./scripts/get-token.sh` 仍保留，可单独刷新。

**与 v4 差异**

- v5 的 bridge 在 **Docker** 内；OAuth 用 `docker compose exec` 调 `get-token.js`（需先 `up.sh`）。
- `CAPTIONS_WS` **必填**，无 `localhost:8767` 默认回退。
- 宿主机映射：`${ZM_RTMS_PORT:-8081}:8081`（Webhook），`${ZOOM_OAUTH_PORT:-3000}:3000`（OAuth 回调）。

**仍须自备公网入口**

- Cloudflare Tunnel / ngrok 等，把 Zoom Webhook 指到 `http://localhost:${ZM_RTMS_PORT}/webhook` 的公网 HTTPS 地址（与 v4 文档一致）。

**仍须每次会议 / 每小时级 token**

- `get-token.sh` → `ZOOM_TEST_TOKEN`；`trigger.sh` 调 `start-rtms.js`（与 v4 `npm run trigger` 同源）。

```bash
# 历史：纯 docker compose 命令行（与脚本等价）
docker compose up -d
docker compose exec -it captions-bridge npm run get-token
docker compose exec -T captions-bridge node src/start-rtms.js <meeting_id> <token>
```

### 6.3 与 v4 共存

- v4 `rtms-server` 监听 `8081`，v5 默认也是 `8081` —— **互斥启动**
- 若要同时跑（极少数场景），把 v5 改到 `8082`，并在 Zoom App 配两个 webhook URL
- v5 **不需要** captions-server / deepgram-asr / nginx，可以独立部署到任意机器

---

## 7. 测试 & 验收

### 7.1 v0.1 验收清单

- [ ] `docker compose up -d` 能起来
- [ ] curl `http://localhost:8081/webhook` 不 500（SDK 自带的 webhook 路由）
- [ ] 启动一个 echo WS server 在 9999，把 `CAPTIONS_WS=ws://host.docker.internal:9999`，进真 Zoom 会议说话能收到字幕 JSON
- [ ] 下游断了 → 3 秒后自动重连，期间打印 drop 警告
- [ ] 字幕字段与 v4 captions-server 收到的**完全一致**（diff 比对一段会议日志）
- [ ] 单元测试覆盖 `caption-final.js` 的 5 类输入：SDK 给 boolean / SDK 给 1/0 / SDK 给字符串 / 句末标点 / 长度阈值

### 7.2 兼容性测试

把 v4 `captions-server` 当下游，**不改任何 captions-server 代码**，让 v5 顶替 v4 rtms-server：

```bash
# v4 captions-server 暴露在 8777
# 启动 v5 时：CAPTIONS_WS=ws://host.docker.internal:8777
# 走完整 v4 链路，应跟原 v4 行为一致
```

通过这个测试 = v5 字幕契约**与 v4 完全等价**。

---

## 8. v0.2 演进路径（不在 v0.1 范围）

下一版要解决的问题（按优先级）：

| 优先级 | 特性 | 改动量 | 解锁场景 |
|---|---|---|---|
| P0 | **反转成 WS Server**（pub/sub） | ~150 行 | 多下游同时订阅，下游变 client 端 |
| P0 | **session 消息**（`session_start` / `session_end` / `speaker_changed`） | ~30 行 | 下游知道会议起止 |
| P1 | **SSE 端点** `/captions/stream` | ~50 行 | 浏览器前端不引 WS |
| P1 | **Webhook 出方向**（POST 到下游 URL） | ~80 行 | 跨网络、跨语言下游 |
| P2 | **历史回放** `GET /captions?meeting_uuid=&since=` | + SQLite | 后处理 / 对账 |
| P2 | **简单鉴权**（`Bearer token` query/header） | ~20 行 | 公网部署 |
| P3 | **多会议并发计数 / Prom 指标** | ~30 行 | 运维 |

**核心原则**：每一档增项**不能破坏 v0.1 的 JSON 契约**。新功能用新字段 / 新 message type，不动老的。

---

## 9. 待确认（🟡 黄灯，v0.1 实施前先拍板）

| # | 问题 | 候选 | 推荐 |
|---|---|---|---|
| Q1 | 项目语言是否锁定 Node.js？ | (a) Node.js 沿用 v4；(b) Python；(c) Go 重写 | **(a)** —— `@zoom/rtms` SDK 只有 Node 版，重写不值 |
| Q2 | 是否带 `start-rtms.js` 触发脚本？ | (a) 带，方便本地测试；(b) 不带，纯库 | **(a)** —— 复用 v4 文件，零额外成本 |
| Q3 | webhook 端口默认值？ | (a) `8081` 跟 v4；(b) `8181` 完全错开 | **(a)** —— 互斥启动更简单；同时跑场景再说 |
| Q4 | `is_final=false` 是否要默认转发？ | (a) 默认转发；(b) 默认仅转发 final，需 env 开关 | **(a)** —— 跟 v4 现状一致，下游可自己 filter |
| Q5 | 是否抽成独立 git repo？ | (a) 仍在 obs-asr-headaudio 仓内；(b) 拆 `zoom-captions-bridge` 独立仓 | **(a) 先行**，v0.2 稳定后再拆仓 |

---

## 10. 实施步骤（v0.1）

> 每一步都是一次 commit，方便回滚。

1. ~~**scaffold**~~：目录、`Dockerfile`、`package.json`、`docker-compose.yml`、`scripts/*.sh`
2. ~~**copy & strip**~~：`server.js` 精简
3. ~~**extract**~~：`caption-final.js` + `tests/caption-final.test.js`
4. ~~**rename & polish**~~：`connectDownstream`、`CAPTIONS_RECONNECT_MS`
5. ~~**dockerize**~~：`docker compose` + 端口映射
6. **compat test**：与 v4 captions 对拍（真会议 / diff 日志）— 待你本地验证
7. ~~**README**~~：`README.md`
8. ~~**handoff**~~：`docker/version4/rtms-server/README.md` + v4 `README.md` 顶部链接

---

## 11. 风险 & 回滚

| 风险 | 概率 | 影响 | 缓解 |
|---|---|---|---|
| `@zoom/rtms` SDK 版本升级断 API | 低 | 高 | `package.json` 锁 `^1.0.0` 同 v4 |
| 下游长时间离线导致字幕全丢 | 中 | 中 | v0.1 文档写明限制；v0.2 加缓冲 |
| `is_final` 启发式误判 | 中 | 低 | 抽出来加单测；阈值可调 |
| webhook 端口冲突 v4 | 高 | 低 | 文档明确 v4/v5 互斥 |
| **Docker linux/arm64 无 @zoom/rtms 预编译** | 高（Apple Silicon 默认） | 高 | **`platform: linux/amd64`**（QEMU）；真 arm64 云机需源码编译或宿主机跑 Node |
| **bookworm `libstdc++6` 过旧** | 高（linux/amd64 预编译 rtms.node） | 高 | 基础镜像 **Debian trixie**（`node:24-trixie-slim`），满足 `GLIBCXX_3.4.31` |

**回滚**：v5 是纯增量目录，不改 v4。出问题直接 `docker compose down` 即可，对 v4 零影响。

---

## 12. 决策日志

- **2026-05-12**：决定先做"保留单下游 push 契约"的 v0.1，**不**直接做反转 WS Server。理由：(1) 保现有 v4 captions-server 兼容；(2) 让外部同事先用上、收反馈；(3) 反转 WS Server 是 v0.2 的事，单独评审。
