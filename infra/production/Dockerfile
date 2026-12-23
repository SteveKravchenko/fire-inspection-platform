# Builds two images: --target api (also the worker) and --target web.
FROM node:26-trixie-slim AS build
ENV NEXT_TELEMETRY_DISABLED=1 TURBO_TELEMETRY_DISABLED=1
RUN npm install --global pnpm@12.30.1
WORKDIR /repo
# The package files first: the install is repeated only when one of them changes.
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY packages/core/package.json packages/core/
COPY packages/sync-client/package.json packages/sync-client/
COPY apps/api/package.json apps/api/
COPY apps/web/package.json apps/web/
COPY apps/mobile/package.json apps/mobile/
COPY e2e/package.json e2e/
RUN pnpm install --frozen-lockfile --filter fire-inspection-platform --filter "@fip/api..." --filter "@fip/web..."
COPY tsconfig.base.json ./
COPY packages/core packages/core
COPY apps/api apps/api
COPY apps/web apps/web
RUN pnpm --filter @fip/api --filter @fip/web build
RUN pnpm --filter @fip/api deploy --prod --legacy /out/api

FROM node:26-trixie-slim AS api
# Chromium prints the PDFs. Rebuild the image regularly, so that it gets Debian's security updates.
RUN apt-get update && apt-get install -y --no-install-recommends chromium fonts-liberation && rm -rf /var/lib/apt/lists/*
ENV NODE_ENV=production CHROMIUM_PATH=/usr/bin/chromium STORAGE_DIR=/data/files
WORKDIR /app
COPY --from=build /out/api ./
RUN mkdir -p /data/files && chown -R node:node /data
USER node
EXPOSE 4000
CMD ["node", "dist/main.js"]

FROM node:26-trixie-slim AS web
ENV NODE_ENV=production HOSTNAME=0.0.0.0 PORT=3000 NEXT_TELEMETRY_DISABLED=1
WORKDIR /app
COPY --from=build /repo/apps/web/.next/standalone ./
USER node
EXPOSE 3000
CMD ["node", "apps/web/server.js"]
