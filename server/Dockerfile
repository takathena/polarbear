# PolarBear server (Rust) — build multi-stage ke satu binary
FROM rust:1-slim AS builder
WORKDIR /app
ENV CARGO_TERM_COLOR=never
# cache dependensi: build dulu dengan Cargo.toml saja agar layer ter-reuse
COPY Cargo.toml Cargo.lock ./
RUN mkdir src && echo "fn main() {}" > src/main.rs && cargo build --release && rm -rf src
COPY src ./src
COPY migrations ./migrations
COPY profiles ./profiles
RUN touch src/main.rs && cargo build --release

FROM debian:bookworm-slim AS runner
RUN apt-get update && apt-get install -y --no-install-recommends ca-certificates curl && \
    rm -rf /var/lib/apt/lists/*
RUN useradd -r -s /usr/sbin/nologin polarbear
COPY --from=builder /app/target/release/polarbear-server /usr/local/bin/polarbear-server
USER polarbear
EXPOSE 8080
ENV PORT=8080
HEALTHCHECK --interval=15s --timeout=5s --retries=5 \
  CMD curl -fsS http://127.0.0.1:8080/api/health >/dev/null || exit 1
CMD ["polarbear-server", "serve"]
