FROM node:22-alpine AS builder
WORKDIR /app

COPY package.json package-lock.json tsconfig.base.json ./
COPY packages/contracts/package.json packages/contracts/
COPY packages/domain/package.json packages/domain/
COPY packages/database/package.json packages/database/
COPY apps/server/package.json apps/server/

RUN npm ci --no-audit --no-fund

COPY packages/contracts packages/contracts
COPY packages/domain packages/domain
COPY packages/database packages/database
COPY apps/server apps/server

RUN npm --workspace=@twiggy/contracts run build \
 && npm --workspace=@twiggy/domain run build \
 && npm --workspace=@twiggy/database run build \
 && npm --workspace=@twiggy/server run build

FROM node:22-alpine AS runner
WORKDIR /app
ENV NODE_ENV=production

COPY --from=builder /app/package.json /app/package-lock.json ./
COPY --from=builder /app/node_modules ./node_modules
COPY --from=builder /app/packages/contracts/package.json packages/contracts/
COPY --from=builder /app/packages/contracts/dist packages/contracts/dist
COPY --from=builder /app/packages/domain/package.json packages/domain/
COPY --from=builder /app/packages/domain/dist packages/domain/dist
COPY --from=builder /app/packages/database/package.json packages/database/
COPY --from=builder /app/packages/database/dist packages/database/dist
COPY --from=builder /app/apps/server/package.json apps/server/
COPY --from=builder /app/apps/server/dist apps/server/dist

EXPOSE 3001
CMD ["node", "apps/server/dist/index.js"]
