# Stage 1: Install dependencies & build Vite frontend bundle
FROM node:22-alpine AS builder
WORKDIR /app

COPY package.json package-lock.json* ./
RUN npm ci

COPY . .
RUN npm run build

# Stage 2: Minimal production runtime (Google Cloud Run / Render / Fly.io)
FROM node:22-alpine AS runner
WORKDIR /app

ENV NODE_ENV=production
ENV PORT=8080

# Copy package manifests & install production + tsx runtime dependencies
COPY package.json package-lock.json* ./
RUN npm ci --omit=dev && npm install tsx && npm cache clean --force

# Copy compiled SPA bundle and TypeScript server engine
COPY --from=builder /app/dist ./dist
COPY --from=builder /app/server.ts ./server.ts
COPY --from=builder /app/server ./server
COPY --from=builder /app/src/shared ./src/shared
COPY --from=builder /app/tsconfig.json ./tsconfig.json

# Run as non-root user for container security
RUN mkdir -p /app/server/data && chown -R node:node /app
USER node

EXPOSE 8080

HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
  CMD wget -qO- http://127.0.0.1:${PORT}/api/health || exit 1

CMD ["npx", "tsx", "server.ts"]
