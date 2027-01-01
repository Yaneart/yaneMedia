FROM rust:1.101.0-bookworm AS build
SHELL ["/bin/bash", "-c"]
WORKDIR /src
COPY Cargo.toml Cargo.lock ./
COPY server/Cargo.toml server/
COPY server/src server/src
COPY backend/assets backend/assets
COPY backend/src backend/src
RUN --mount=type=cache,target=/usr/local/cargo/registry \
    --mount=type=cache,target=/usr/local/cargo/git \
    --mount=type=cache,target=/src/target,sharing=locked \
    cargo clean --release -p yanemedia-server && \
    cargo build --locked --release --bins && \
    mkdir /bin-out && cp target/release/{yanemedia-public,db-migrate,catalog-sync,catalog-cleanup,avatar-cleanup,probe-torrent-discovery} /bin-out/

FROM node:24.18.0-bookworm-slim AS seed
WORKDIR /seed
RUN npm install --no-audit --no-fund pg@8.23.0 sharp@0.35.5
COPY backend/assets assets
COPY backend/src src
COPY scripts/dev-catalog.mjs .

FROM debian:bookworm-slim AS public
RUN apt-get update && apt-get install -y --no-install-recommends ca-certificates curl libstdc++6 && rm -rf /var/lib/apt/lists/*
WORKDIR /app
RUN curl -fsSL https://registry.npmjs.org/@img/sharp-libvips-linux-x64/-/sharp-libvips-linux-x64-1.3.4.tgz -o vips.tgz && \
    echo 'e371cb713fc8822c96a0d3fb60a3d092799d0aefab6d7f1fb3b72d8d75f1d109  vips.tgz' | sha256sum -c - && \
    tar xzf vips.tgz -C /usr/local/lib --strip-components=2 package/lib/libvips-cpp.so.8.18.7 && ldconfig && rm vips.tgz
COPY backend/drizzle drizzle
RUN chmod -R a+rX drizzle
COPY --from=build /bin-out/ /usr/local/bin/
CMD ["yanemedia-public"]

FROM public AS development
COPY --from=seed /usr/local/bin/node /usr/local/bin/
COPY --from=seed /seed/ ./
CMD ["sh", "-ec", "db-migrate drizzle && node dev-catalog.mjs && exec yanemedia-public"]

FROM public AS runtime
