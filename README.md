# v5 — Zoom RTMS Captions Bridge

独立部署：**Zoom RTMS 实时字幕 → 你指定的 WebSocket Server**（与 v4 captions 消息契约一致）。不包含 ASR、TTS、LLM、音频落盘。

详细设计见 [`design.md`](./design.md)。

## 快速开始

```bash
cd docker/version5-rtms-only
cp .env.example .env
# 编辑 .env：ZM_RTMS_CLIENT / ZM_RTMS_SECRET / CAPTIONS_WS / ZOOM_MEETING_NUMBER
```

**下游 WS**：任意语言起一个 WebSocket Server，监听例如 `9999`，然后把 `CAPTIONS_WS` 设为：

- 下游跑在本机：`ws://host.docker.internal:9999`
- 对接 v4 captions（宿主机端口）：`ws://host.docker.internal:8777`

```bash
chmod +x scripts/*.sh
./scripts/up.sh
```

暴露 Webhook（与 v4 相同思路）：例如 Cloudflare Tunnel / ngrok 指到本机 `ZM_RTMS_PORT`（默认 `8081`），在 Zoom App 里配置 `https://<公网>/webhook`。

### OAuth Token + 触发会议 RTMS（一步完成，与 v4 一致）

```bash
./scripts/trigger.sh
# 或：./scripts/trigger.sh <meeting_number> <eyJ...>
```

- **没有 `ZOOM_TEST_TOKEN`**：自动开 OAuth 浏览器授权 → 拿到 token 后**自动写入 `.env`** → 再 PATCH 触发 RTMS。
- **已有 `ZOOM_TEST_TOKEN`（约 1h 有效）**：直接跳过 OAuth，只触发 RTMS。
- Token 过期（Zoom 返回 401）：删掉 `.env` 里的 `ZOOM_TEST_TOKEN=`，再跑一次 `./scripts/trigger.sh` 重新授权。
- `./scripts/get-token.sh` 仍保留，可单独刷新 token。

### 健康检查 / 停止

```bash
./scripts/status.sh
./scripts/down.sh
```

## 下游消息格式

每条字幕一条 JSON（与 v4 `rtms-server` → `captions-server` 一致）：

```json
{
  "type": "caption",
  "meeting_uuid": "…",
  "text": "…",
  "speaker": "…",
  "timestamp": "HH:MM:SS",
  "is_final": true,
  "user_id": 12345
}
```

`user_id` 可选。`is_final` 含义与 v4 相同（SDK 字段优先，否则启发式）。

## 开发

```bash
cd captions-bridge
npm install
npm test
npm start   # 需本机 .env 含 CAPTIONS_WS 等
```

在 **Apple Silicon（M 系列）** 上，Docker 默认 `linux/arm64`，而 `@zoom/rtms` **没有** `linux-arm64` 预编译包。镜像因此固定 **`linux/amd64`**（QEMU 转译）。

基础镜像使用 **`node:24-trixie-slim`**：`node:22-bookworm/slim` 自带的 `libstdc++6` 偏旧，加载预编译的 `rtms.node` 时会报 `GLIBCXX_3.4.31 not found`；trixie 带的 C++ 运行库版本足够。

- **端口**：默认与 v4 宿主机 `rtms-server` 共用 `8081`，**不要同时跑** v4 `up.sh` 与 v5。
- **替换**：可停掉 v4 宿主机 `rtms-server`，仅跑 v5 容器，并把 `CAPTIONS_WS` 指到 v4 `captions` 的 `8777`，以验证字幕链路。
