FROM oven/bun:1.3.14 AS dependencies

WORKDIR /backend

COPY package.json bun.lock ./
RUN bun install --frozen-lockfile --network-concurrency 8

FROM node:24.18.0-bookworm-slim AS source
WORKDIR /backend
COPY --from=dependencies /backend/node_modules ./node_modules
COPY . .

FROM source AS build
RUN npm run build

FROM node:24.18.0-bookworm-slim AS runtime
WORKDIR /backend
COPY --from=dependencies /backend/node_modules ./node_modules
COPY --from=build /backend/dist ./dist
COPY package.json bun.lock drizzle.config.ts ./
COPY drizzle ./drizzle
COPY scripts ./scripts
COPY assets ./assets
EXPOSE 3000
CMD ["node", "dist/main"]
