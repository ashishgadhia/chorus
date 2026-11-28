# Chorus: one container, one process. Built by Cloud Build into Artifact Registry; run on a Container-Optimized OS VM.
FROM node:22-alpine AS build
WORKDIR /app
COPY package.json package-lock.json ./
COPY apps/console/package.json apps/console/
RUN npm ci --ignore-scripts
COPY tsconfig.json vitest.config.ts ./
COPY src src
COPY docs/brand docs/brand
COPY apps/console apps/console
RUN npm run check && npm run build:console

FROM node:22-alpine
ENV NODE_ENV=production DEPLOY_ENV=production PORT=3200
WORKDIR /app
COPY package.json package-lock.json ./
COPY apps/console/package.json apps/console/
RUN npm ci --omit=dev --ignore-scripts --workspaces=false && npm cache clean --force
COPY --from=build /app/src src
COPY --from=build /app/tsconfig.json ./
COPY --from=build /app/apps/console/dist apps/console/dist
COPY package package
USER node
EXPOSE 3200
HEALTHCHECK --interval=30s --timeout=5s --retries=3 CMD wget -qO- http://127.0.0.1:3200/health || exit 1
CMD ["node", "--import", "tsx", "src/index.ts"]
