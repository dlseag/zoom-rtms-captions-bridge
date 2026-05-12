# @zoom/rtms: (1) linux/amd64 prebuild — not linux-arm64 (Apple Silicon default).
# (2) Prebuilt rtms.node needs GLIBCXX_3.4.31+; bookworm's libstdc++6 stops at ~3.4.30.
# → Debian trixie + amd64. Node 24 satisfies @zoom/rtms engines (>=22).
FROM --platform=linux/amd64 node:24-trixie-slim
WORKDIR /app
COPY package*.json ./
RUN npm ci --omit=dev
RUN mkdir -p /app/logs
COPY src ./src
EXPOSE 8081 3000
CMD ["node", "src/server.js"]
