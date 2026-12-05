#!/bin/sh
# Demo pulse: jaga data perangkat demo tetap segar saat presentasi.
set -eu
export PATH=/usr/local/bin:/usr/bin:/bin
cd /opt/polarbear-v1.1-rust-edition
docker compose exec -T db psql -U polarbear -d polarbear -v ON_ERROR_STOP=1 < demo-pulse.sql >/dev/null
