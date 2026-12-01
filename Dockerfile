FROM rust:1-slim AS builder
WORKDIR /app

# Cache dependencies first
COPY Cargo.toml ./
RUN mkdir -p src migrations templates && \
    echo "fn main() {}" > src/main.rs && \
    cargo build --release && \
    rm -rf src

# Build real application
COPY src ./src
COPY migrations ./migrations
COPY templates ./templates
COPY main.py ./main.py
RUN touch src/main.rs && cargo build --release

FROM debian:bookworm-slim
RUN apt-get update && apt-get install -y --no-install-recommends ca-certificates && rm -rf /var/lib/apt/lists/*
WORKDIR /app
COPY --from=builder /app/target/release/hyperbola /usr/local/bin/hyperbola
COPY static ./static
EXPOSE 8000
CMD ["hyperbola"]
