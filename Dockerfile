# ---------- web build ----------
FROM node:22-bookworm-slim AS web
WORKDIR /app
COPY client/package.json client/package-lock.json ./client/
RUN cd client && npm ci --no-audit --no-fund --legacy-peer-deps
COPY client ./client
RUN cd client && npm run build

# ---------- runtime ----------
FROM node:22-bookworm-slim AS runtime
ENV NODE_ENV=production \
    PORT=4000 \
    ISP_DATA_DIR=/data \
    AUTOMATION_INTERVAL_MINUTES=60 \
    WORKFLOW_SCHEDULER_INTERVAL_SECONDS=0 \
    WORKFLOW_SCHEDULER_MAX_RETRIES=3 \
    WORKFLOW_SCHEDULER_BACKOFF_MS=1000 \
    WORKFLOW_SCHEDULER_MAX_BACKOFF_MS=60000
WORKDIR /app

COPY package.json package-lock.json ./
RUN npm ci --omit=dev --no-audit --no-fund && npm cache clean --force

COPY server ./server
COPY --from=web /app/client/dist ./client/dist

RUN groupadd --system --gid 10001 isp \
 && useradd --system --uid 10001 --gid isp --home /data isp \
 && mkdir -p /data && chown -R isp:isp /data
USER isp

EXPOSE 4000
VOLUME ["/data"]

HEALTHCHECK --interval=30s --timeout=5s --start-period=15s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:'+(process.env.PORT||4000)+'/api/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"

CMD ["node", "server/index.js"]
