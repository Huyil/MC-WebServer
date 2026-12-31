FROM node:22-alpine AS builder
WORKDIR /app

COPY package.json package-lock.json tsconfig.base.json ./
COPY packages/protocol/package.json packages/protocol/
COPY apps/gateway/package.json apps/gateway/
COPY apps/web/package.json apps/web/
RUN npm ci

COPY packages/protocol packages/protocol
COPY apps/gateway apps/gateway
COPY apps/web apps/web
RUN npm run build

FROM node:22-alpine AS runner
WORKDIR /app
ENV NODE_ENV=production
ENV GATEWAY_HOST=0.0.0.0
ENV GATEWAY_PORT=3081
ENV GATEWAY_ADMIN_PORT=0

COPY --from=builder /app/package.json /app/package-lock.json ./
COPY --from=builder /app/node_modules ./node_modules
COPY --from=builder /app/packages/protocol ./packages/protocol
COPY --from=builder /app/apps/gateway ./apps/gateway
COPY --from=builder /app/apps/web/dist ./apps/web/dist

RUN mkdir -p /app/data && chown -R node:node /app
USER node

EXPOSE 3081
HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
  CMD wget -qO- http://127.0.0.1:3081/health || exit 1

CMD ["node", "--import", "tsx", "apps/gateway/src/index.ts"]
