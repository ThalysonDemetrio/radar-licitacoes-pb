# syntax=docker/dockerfile:1

# ---------- Stage 1: build ----------
FROM node:26.14.0-bookworm-slim AS builder
WORKDIR /app

COPY package.json package-lock.json* ./
RUN npm ci

COPY tsconfig.json ./
COPY src ./src
RUN npm run build \
 && npm prune --omit=dev

# ---------- Stage 2: runtime ----------
FROM node:26.14.0-bookworm-slim AS runtime
ENV NODE_ENV=production \
    TZ=America/Recife
WORKDIR /app

COPY --from=builder --chown=node:node /app/node_modules ./node_modules
COPY --from=builder --chown=node:node /app/dist ./dist
COPY --chown=node:node package.json ./

# Diretório do SQLite. Deve ser montado como volume para persistir entre reinícios.
RUN mkdir -p /app/data && chown -R node:node /app/data
VOLUME ["/app/data"]

USER node

CMD ["node", "dist/index.js"]
