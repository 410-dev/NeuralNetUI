FROM node:22-bookworm-slim AS dependencies

WORKDIR /app
RUN apt-get update && apt-get install -y --no-install-recommends python3 make g++ \
    && rm -rf /var/lib/apt/lists/*
COPY package.json package-lock.json ./
RUN npm ci

FROM node:22-bookworm-slim AS builder

WORKDIR /app
ENV NEXT_TELEMETRY_DISABLED=1
COPY --from=dependencies /app/node_modules ./node_modules
COPY . .
RUN NEURAL_CHAT_DATA_DIR=/tmp/neural-chat-build-data node --experimental-strip-types --input-type=module -e "await import('./lib/database.ts')" \
    && NEURAL_CHAT_DATA_DIR=/tmp/neural-chat-build-data npm run build \
    && mkdir -p public

FROM node:22-bookworm-slim AS runner

WORKDIR /app
ENV NODE_ENV=production \
    NEXT_TELEMETRY_DISABLED=1 \
    HOSTNAME=0.0.0.0 \
    PORT=3000 \
    NEURAL_CHAT_DATA_DIR=/app/data \
    NEURAL_CHAT_PYTHON=python3

# ffmpeg merges the video and audio streams the built-in YouTube tool downloads.
RUN apt-get update && apt-get install -y --no-install-recommends python3 python3-pip fonts-noto-cjk ffmpeg \
    && rm -rf /var/lib/apt/lists/*

COPY --from=builder --chown=node:node /app/.next/standalone ./
COPY --from=builder --chown=node:node /app/.next/static ./.next/static
COPY --from=builder --chown=node:node /app/public ./public
COPY --from=builder --chown=node:node /app/requirements.txt ./requirements.txt
COPY --from=builder --chown=node:node /app/scripts/ddgs-search.py ./scripts/ddgs-search.py
COPY --from=builder --chown=node:node /app/scripts/process-pdf.py ./scripts/process-pdf.py
COPY --from=builder --chown=node:node /app/scripts/read-backup.mjs ./scripts/read-backup.mjs

RUN pip3 install --no-cache-dir --break-system-packages -r requirements.txt

# The npm 7zip-bin tarball does not keep the executable bit on its Linux binary.
RUN find /app/node_modules/7zip-bin -type f -name 7za -exec chmod 755 {} +

RUN mkdir -p /app/data && chown node:node /app/data

USER node
EXPOSE 3000
VOLUME ["/app/data"]

HEALTHCHECK --interval=10s --timeout=5s --start-period=20s --retries=6 \
  CMD ["node", "-e", "fetch('http://127.0.0.1:3000').then(r=>{if(!r.ok)process.exit(1)}).catch(()=>process.exit(1))"]

CMD ["node", "server.js"]
