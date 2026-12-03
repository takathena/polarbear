# PolarBear — production image (multi-stage, standalone output)
# Build:  docker build -t polarbear .
# Run:    lihat docker-compose.yml

FROM node:22-alpine AS deps
WORKDIR /app
COPY package.json ./
RUN npm install --no-audit --no-fund

FROM node:22-alpine AS builder
WORKDIR /app
COPY --from=deps /app/node_modules ./node_modules
COPY . .
ENV NEXT_TELEMETRY_DISABLED=1
# DATABASE_URL hanya dipakai saat build (tidak mengakses DB sungguhan)
ENV DATABASE_URL=file:/tmp/build-placeholder.db
RUN npx prisma generate && npm run build

FROM node:24-alpine AS runner
WORKDIR /app
ENV NODE_ENV=production PORT=3000 HOSTNAME=0.0.0.0 NEXT_TELEMETRY_DISABLED=1
RUN addgroup -S nodejs && adduser -S nextjs -G nodejs && mkdir -p /data && chown -R nextjs:nodejs /data

COPY --from=builder /app/.next/standalone ./
# prisma CLI + schema untuk migrasi otomatis saat start
COPY --from=builder /app/node_modules/prisma ./node_modules/prisma
COPY --from=builder /app/prisma/schema.prisma ./prisma/schema.prisma
COPY --from=builder /app/scripts ./scripts
COPY --from=builder /app/tools ./tools

USER nextjs
EXPOSE 3000
VOLUME /data
ENV DATABASE_URL=file:/data/polarbear.db

# migrasi skema otomatis (idempoten) lalu jalankan server + jobs latar belakang
CMD ["sh", "-c", "npx prisma db push --skip-generate --accept-data-loss && node server.js"]
