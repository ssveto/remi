# Node server + built client image.
# Build:  docker build -f server/Dockerfile -t remi .
# Run:    docker run --env-file server/.env -p 3000:3000 remi
#
# Migrations are NOT applied automatically; run them once against the target DB:
#   docker run --rm --env-file server/.env remi npm run db:migrate --workspace=server
FROM node:22-slim

ENV NODE_ENV=production
WORKDIR /app

# Install dependencies first so this layer caches across source changes.
COPY package.json package-lock.json ./
COPY client/package.json client/package.json
COPY server/package.json server/package.json
COPY shared/package.json shared/package.json
RUN npm ci --no-audit --no-fund

# Source + production build (client bundle and server/shared TypeScript).
COPY . .
RUN npm run build

EXPOSE 3000
CMD ["node", "server/dist/server/src/index.js"]
