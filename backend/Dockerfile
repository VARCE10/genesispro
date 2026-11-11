# GenesisPro Backend - Production Dockerfile
FROM node:24-alpine@sha256:a34ab6d7f6f4813f4d0c5469d74685604b962fbdbf5793a7bc7b4998ecb867c8 AS builder

WORKDIR /app

# Install dependencies first (cache layer)
COPY package.json package-lock.json ./
RUN npm ci --omit=dev && npm cache clean --force

# ---
FROM node:24-alpine@sha256:a34ab6d7f6f4813f4d0c5469d74685604b962fbdbf5793a7bc7b4998ecb867c8

# Security: non-root user + ffmpeg for fight recording concatenation
RUN apk add --no-cache ffmpeg && \
    addgroup -g 1001 -S genesispro && \
    adduser -S genesispro -u 1001 -G genesispro

WORKDIR /app

# Copy dependencies from builder
COPY --from=builder /app/node_modules ./node_modules

# Copy application code
COPY package.json ./
COPY src/ ./src/

# Create uploads and logs directories
RUN mkdir -p uploads logs && chown -R genesispro:genesispro /app

USER genesispro

EXPOSE 3000

HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
  CMD wget --no-verbose --tries=1 --spider http://127.0.0.1:3000/health || exit 1

CMD ["node", "src/app.js"]
