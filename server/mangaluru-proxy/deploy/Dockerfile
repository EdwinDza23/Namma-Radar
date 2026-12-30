# Mangaluru GPS Backend Proxy — Minimal Node.js 24+ Runtime
# Zero credentials are baked into this image. Provide secrets strictly at runtime via env.
FROM node:24-alpine

WORKDIR /app
ENV NODE_ENV=production \
    PROXY_HOST=0.0.0.0 \
    PROXY_PORT=8787

# Copy only the backend proxy, shared pure TS contract/normalizer dependencies, and static route catalog.
COPY package.json ./
COPY server/mangaluru-proxy ./server/mangaluru-proxy
COPY src/cities/mangaluru/proxy-contract.ts ./src/cities/mangaluru/proxy-contract.ts
COPY src/core ./src/core
COPY src/data/providers/gtfs-realtime-provider.ts ./src/data/providers/gtfs-realtime-provider.ts
COPY src/features/bmtc/bus-network.ts ./src/features/bmtc/bus-network.ts
COPY src/types.ts ./src/types.ts
COPY public/data/cities/mangaluru/bus/routes.json ./public/data/cities/mangaluru/bus/routes.json

USER node
EXPOSE 8787

HEALTHCHECK --interval=30s --timeout=5s --start-period=5s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:' + (process.env.PROXY_PORT || 8787) + '/api/proxy/mangaluru/health').then(r => process.exit(r.ok ? 0 : 1)).catch(() => process.exit(1))"

CMD ["node", "server/mangaluru-proxy/index.ts"]
