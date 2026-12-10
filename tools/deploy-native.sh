#!/bin/sh
# Deploy native (tanpa Docker app) ke staging 10.10.66.10.
# Alur: edit di lokal -> script ini -> tar via ssh -> cargo/next build di server -> restart systemd.
# Hanya db (Timescale) + caddy yang tetap Docker di server; jangan timpa file adaptasi server.
#
# Pakai:
#   tools/deploy-native.sh --dry-run          # lihat file yang akan dikirim, tanpa aksi
#   tools/deploy-native.sh                    # kirim file berubah (git diff + untracked)
#   tools/deploy-native.sh server/src/routes/reports.rs ui/src/components/polarbear/reports.tsx
set -eu
ROOT=$(CDPATH= cd -- "$(dirname "$0")/.." && pwd)
REMOTE=/opt/polarbear-v1.1-rust-edition
cd "$ROOT"

dry=0
if [ "${1:-}" = "--dry-run" ]; then dry=1; shift; fi

if [ "$#" -gt 0 ]; then
  files="$*"
else
  files=$( { git diff --name-only; git ls-files --others --exclude-standard; } | sort -u )
fi

# File versi-server berbeda secara sengaja di staging: jangan pernah timpa dari lokal.
filtered=""
for f in $files; do
  case "$f" in
    Caddyfile|docker-compose.yml|docker-compose.override.yml|.env|native.env|.env.example|README.md) echo "skip (versi server): $f" ;;
    *) [ -f "$f" ] && filtered="$filtered $f" || echo "skip (tidak ada/hapus manual): $f" ;;
  esac
done
[ -n "$filtered" ] || { echo "tidak ada file untuk deploy"; exit 1; }

need_server=0; need_ui=0
for f in $filtered; do
  case "$f" in
    server/*) need_server=1 ;;
    ui/*) need_ui=1 ;;
  esac
done

echo "files:$filtered"
echo "build server=$need_server ui=$need_ui dry=$dry"
[ "$dry" = 1 ] && exit 0

# ponytail: tar-over-ssh, bukan rsync (server tak punya rsync) dan bukan scp per-file.
tar cf - $filtered | ssh staging "tar xf - -C $REMOTE"

if [ "$need_server" = 1 ]; then
  # Binary jalan tak bisa ditimpa cp (Text file busy); tulis file baru lalu rename di atasnya.
  ssh staging "set -e; cd $REMOTE/server; cargo build --release; cp -a polarbear-server polarbear-server.bak-\$(date +%Y%m%d%H%M%S); cp target/release/polarbear-server polarbear-server.new; mv polarbear-server.new polarbear-server; systemctl restart polarbear-server; sleep 1; curl -fs http://127.0.0.1:8080/api/health; echo"
fi
if [ "$need_ui" = 1 ]; then
  ssh staging "set -e; cd $REMOTE/ui; npm run build; systemctl restart polarbear-ui; sleep 1; curl -fs -o /dev/null -w 'ui:%{http_code}\n' http://127.0.0.1:3000/"
fi
curl -fs http://10.10.66.10/api/health; echo
echo "OK: http://10.10.66.10/"
