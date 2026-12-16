# PolarBear server (Go) — build multi-stage ke satu binary (paritas pola Dockerfile Rust)
FROM golang:1.23-alpine AS build
WORKDIR /src
ENV GOFLAGS=-mod=mod
COPY go.mod go.sum* ./
RUN go mod download
COPY . .
RUN CGO_ENABLED=0 go build -trimpath -o /polarbear-server .

FROM debian:bookworm-slim AS runner
RUN apt-get update && apt-get install -y --no-install-recommends ca-certificates curl && \
    rm -rf /var/lib/apt/lists/*
RUN useradd -r -s /usr/sbin/nologin polarbear
COPY --from=build /polarbear-server /usr/local/bin/polarbear-server
COPY adm4.csv /usr/local/bin/adm4.csv
USER polarbear
EXPOSE 8080
ENV PORT=8080
HEALTHCHECK --interval=15s --timeout=5s --retries=5 \
  CMD curl -fsS http://127.0.0.1:8080/api/health >/dev/null || exit 1
ENTRYPOINT []
CMD ["polarbear-server", "serve"]
