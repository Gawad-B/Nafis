# The app for `docker compose up`: builds the website, then runs the server from the TypeScript sources.
FROM node:22-bookworm-slim AS web
WORKDIR /app
# Package files first, so that a code change does not install again.
COPY package.json package-lock.json ./
RUN npm ci --no-audit --no-fund
COPY tsconfig.json vite.config.ts ./
COPY src ./src
RUN npx vite build

FROM node:22-bookworm-slim
ENV NODE_ENV=production HOST=0.0.0.0 STANDARD_EXPERIMENTS=1
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev --no-audit --no-fund && npm cache clean --force
COPY db ./db
COPY data ./data
# Not src/web: the server only needs the built website.
COPY src/core ./src/core
COPY src/db ./src/db
COPY src/etl ./src/etl
COPY src/server ./src/server
COPY src/shared ./src/shared
COPY --from=web /app/dist/web ./dist/web
# The files belong to root: the server can read them and cannot change them.
USER node
# Prepare the database, then hand the process over to the server so that a stop signal reaches it.
CMD ["sh", "-c", "node --import tsx src/etl/first-run.ts && exec node --import tsx src/server/index.ts"]
