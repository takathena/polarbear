#!/bin/sh
# Demo pulse: jaga data perangkat demo tetap segar saat presentasi.
set -eu
export PATH=/usr/local/bin:/usr/bin:/bin
cd "$(dirname "$0")"
docker compose exec -T db psql -U polarbear -d polarbear -v ON_ERROR_STOP=1 < demo-pulse.sql >/dev/null
