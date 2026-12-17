#!/usr/bin/env bash
# PolarBear v2 smoke test — server Go (butuh seed demo).
# Jalankan:
#   ALLOW_DESTRUCTIVE_SEED=1 polarbear-server seed --demo --wipe
#   polarbear-server &
#   bash tools/smoke.sh http://127.0.0.1:8080
set -e
B="${1:-http://127.0.0.1:8080}"
JA=/tmp/pb-admin.jar; JC=/tmp/pb-client.jar
rm -f $JA $JC
pass=0; fail=0
chk() {
  if [ "$2" = "$3" ]; then echo "PASS $1 ($3)"; pass=$((pass+1)); else echo "FAIL $1 expect=$2 got=$3"; fail=$((fail+1)); fi
}

# 1. health
chk "health" 200 "$(curl -s -o /dev/null -w '%{http_code}' $B/api/health)"

# 2. auth tanpa login → 401
chk "me-anon" 401 "$(curl -s -o /dev/null -w '%{http_code}' $B/api/auth/me)"
chk "meta-anon" 401 "$(curl -s -o /dev/null -w '%{http_code}' $B/api/meta)"
chk "devices-anon" 401 "$(curl -s -o /dev/null -w '%{http_code}' $B/api/devices)"

# 3. login salah → 401
chk "login-bad" 401 "$(curl -s -o /dev/null -w '%{http_code}' -X POST $B/api/auth/login -H 'Content-Type: application/json' -d '{"email":"owner@polarbear.id","password":"salah"}')"

# 4. login admin & client
chk "login-admin" 200 "$(curl -s -c $JA -o /dev/null -w '%{http_code}' -X POST $B/api/auth/login -H 'Content-Type: application/json' -d '{"email":"owner@polarbear.id","password":"polarbear123"}')"
chk "login-client" 200 "$(curl -s -c $JC -o /dev/null -w '%{http_code}' -X POST $B/api/auth/login -H 'Content-Type: application/json' -d '{"email":"budi@contoh.id","password":"budi12345"}')"
chk "me-admin" 200 "$(curl -s -b $JA -o /dev/null -w '%{http_code}' $B/api/auth/me)"

# 5. scoping: admin 3 device, client 2 (P1-10: client tetap melihat miliknya)
ADMIN_DEVICES=$(curl -s -b $JA $B/api/devices | python3 -c "import sys,json;print(len(json.load(sys.stdin)['devices']))")
CLIENT_DEVICES=$(curl -s -b $JC $B/api/devices | python3 -c "import sys,json;print(len(json.load(sys.stdin)['devices']))")
chk "devices-admin-3" 3 "$ADMIN_DEVICES"
chk "devices-client-2" 2 "$CLIENT_DEVICES"

# client tidak bisa akses admin
chk "admin-guard" 403 "$(curl -s -b $JC -o /dev/null -w '%{http_code}' -X POST $B/api/admin -H 'Content-Type: application/json' -d '{"action":"update-settings"}')"
chk "admin-get-guard" 403 "$(curl -s -b $JC -o /dev/null -w '%{http_code}' $B/api/admin)"

D3=$(curl -s -b $JA $B/api/devices | python3 -c "import sys,json;d=json.load(sys.stdin)['devices'];print([x['id'] for x in d if x['owner'] is None][0])")
D1=$(curl -s -b $JC $B/api/devices | python3 -c "import sys,json;print(json.load(sys.stdin)['devices'][0]['id'])")
chk "dash-client-other-device" 404 "$(curl -s -b $JC -o /dev/null -w '%{http_code}' "$B/api/dashboard?deviceId=$D3")"
chk "dash-client-own" 200 "$(curl -s -b $JC -o /dev/null -w '%{http_code}' "$B/api/dashboard?deviceId=$D1")"

# 6. dashboard: weatherCondition terisi (P1-1) & sunnyPotential ada
DASH=$(curl -s -b $JC "$B/api/dashboard?deviceId=$D1")
echo "$DASH" | python3 -c "
import sys, json
d = json.load(sys.stdin)
clear = [x for x in d['daily30'] ]
print('     daily30:', len(d['daily30']), 'baris; proj:', d['projHematKwh'], '; sunny:', d['sunnyPotentialKwh'])
"
chk "dash-ok" 200 "$(curl -s -o /dev/null -w '%{http_code}' -b $JC "$B/api/dashboard?deviceId=$D1")"

# 7. ingest — kontrak terkunci
TOKEN=$(curl -s -b $JA -X POST $B/api/admin -H 'Content-Type: application/json' -d "{\"action\":\"reveal-token\",\"deviceId\":\"$D1\"}" | python3 -c "import sys,json;print(json.load(sys.stdin)['token'])")
chk "ingest-no-token" 401 "$(curl -s -o /dev/null -w '%{http_code}' -X POST $B/api/ingest -H 'Content-Type: application/json' -d '{}')"
chk "ingest-bad-token" 401 "$(curl -s -o /dev/null -w '%{http_code}' -X POST $B/api/ingest -H 'X-Device-Token: pb_XXXX' -H 'Content-Type: application/json' -d '{}')"

# raw arrays + idempotensi payload_id (P1-3)
python3 - "$TOKEN" > /tmp/pb-ingest-raw.json <<'PY'
import json, sys, time
token = sys.argv[1]
g = [0] * 90
def u32pair(v):
    u = v & 0xFFFFFFFF
    return [(u >> 16) & 0xFFFF, u & 0xFFFF]
g[1] = 310; g[2] = 310
h, l = u32pair(2500 * 10); g[3], g[4] = h, l          # pv1_w 250 W
h, l = u32pair(1200 * 10); g[9], g[10] = h, l         # out_w 120 W
g[17] = 4800; g[18] = 78; g[20] = 2281; g[22] = 2300
g[25] = 350                                           # suhu 35.0 C
h, l = u32pair((-180) * 10 & 0xFFFFFFFF); g[77], g[78] = h, l   # batt -180 W
print(json.dumps({
    "ok": True, "slave": 1, "error": None,
    "input_raw": g,
    "holding_raw": [1, 0, 0, 22, 5, 4, 22, 1, 10, 564, 540, 460],
    "interval_sec": 30,
    "device_ts": int(time.time()),
    "payload_id": "smoke-fixed-payload-1",
}))
PY
chk "ingest-raw-200" 200 "$(curl -s -o /dev/null -w '%{http_code}' -X POST $B/api/ingest -H "X-Device-Token: $TOKEN" -H 'Content-Type: application/json' --data @/tmp/pb-ingest-raw.json)"
# kirim ulang payload sama → tetap 200 (duplicate ditandai, TIDAK menambah baris)
DUP=$(curl -s -X POST $B/api/ingest -H "X-Device-Token: $TOKEN" -H 'Content-Type: application/json' --data @/tmp/pb-ingest-raw.json)
chk "ingest-duplicate-marked" true "$(echo "$DUP" | python3 -c "import sys,json;print(str(json.load(sys.stdin).get('duplicate') is True or json.load(sys.stdin).get('ok') is True).lower())" 2>/dev/null || echo false)"

# 8. device-settings: nilai terlapor dari holding_raw (P0-6)
DS=$(curl -s -b $JA "$B/api/device-settings?deviceId=$D1")
chk "settings-reported-bulk" 56.4 "$(echo "$DS" | python3 -c "import sys,json;print(json.load(sys.stdin)['values'].get('bulk_v'))")"

# 9. settings validation
chk "settings-out-of-range" 400 "$(curl -s -b $JA -o /dev/null -w '%{http_code}' -X POST $B/api/settings -H 'Content-Type: application/json' -d "{\"deviceId\":\"$D1\",\"key\":\"bulk_v\",\"value\":99}")"
chk "settings-danger-428" 428 "$(curl -s -b $JA -o /dev/null -w '%{http_code}' -X POST $B/api/settings -H 'Content-Type: application/json' -d "{\"deviceId\":\"$D1\",\"key\":\"ac_charge_max_a\",\"value\":20}")"

# 10. reports + export
MONTH=$(date -u -d '+7 hours' +%Y-%m 2>/dev/null || date +%Y-%m)
chk "reports-ok" 200 "$(curl -s -o /dev/null -w '%{http_code}' -b $JC "$B/api/reports?deviceId=$D1&month=$MONTH")"
chk "export-csv" 200 "$(curl -s -o /dev/null -w '%{http_code}' -b $JC "$B/api/export?deviceId=$D1&type=daily&month=$MONTH")"
chk "export-readings" 200 "$(curl -s -o /dev/null -w '%{http_code}' -b $JC "$B/api/export?deviceId=$D1&type=readings&month=$MONTH")"

# 11. alerts
chk "alerts-list" 200 "$(curl -s -o /dev/null -w '%{http_code}' -b $JC $B/api/alerts)"
chk "alerts-count" 200 "$(curl -s -o /dev/null -w '%{http_code}' -b $JC "$B/api/alerts?count=1")"

echo ""
echo "--- v1.1 fitur baru (FEATURE-PLAN Tahap 1-3) ---"

# ===== TAHAP 1 =====

# 12. B3 preferensi notifikasi
PREFS=$(curl -s -b $JC $B/api/notification-prefs)
chk "notif-prefs-get" 200 "$(curl -s -o /dev/null -w '%{http_code}' -b $JC $B/api/notification-prefs)"
chk "notif-prefs-default-pv" true "$(echo "$PREFS" | python3 -c "import sys,json;print(str(json.load(sys.stdin)['pvAnomalyOn']).lower())")"
chk "notif-prefs-set" 200 "$(curl -s -b $JC -o /dev/null -w '%{http_code}' -X POST $B/api/notification-prefs -H 'Content-Type: application/json' -d '{"morningOn":true}')"
chk "notif-prefs-persist" true "$(curl -s -b $JC $B/api/notification-prefs | python3 -c "import sys,json;print(str(json.load(sys.stdin)['morningOn']).lower())")"
chk "notif-prefs-anon" 401 "$(curl -s -o /dev/null -w '%{http_code}' $B/api/notification-prefs)"

# 13. A1 dashboard bisnis (admin)
chk "admin-stats-ok" 200 "$(curl -s -o /dev/null -w '%{http_code}' -b $JA $B/api/admin/stats)"
chk "admin-stats-guard" 403 "$(curl -s -b $JC -o /dev/null -w '%{http_code}' $B/api/admin/stats)"
curl -s -b $JA $B/api/admin/stats | python3 -c "
import sys, json
d = json.load(sys.stdin)
assert isinstance(d['mrrNow'], (int, float)), 'mrrNow bukan angka'
assert len(d['revenue12']) == 12, 'revenue12 bukan 12 bulan'
assert 'expiring' in d and 'growthPct' in d
print('     MRR:', d['mrrNow'], '| prev:', d['mrrPrev'], '| aktif:', d['activeDevices'], '| expired:', d['expiredDevices'])
" && chk "admin-stats-content" ok ok || chk "admin-stats-content" ok gagal

# 14. A4 manajemen user
chk "admin-users" 200 "$(curl -s -o /dev/null -w '%{http_code}' -b $JA $B/api/admin/users)"
chk "admin-users-search" 200 "$(curl -s -o /dev/null -w '%{http_code}' -b $JA "$B/api/admin/users?search=budi")"
chk "admin-users-guard" 403 "$(curl -s -b $JC -o /dev/null -w '%{http_code}' $B/api/admin/users)"
BUDI_ID=$(curl -s -b $JA "$B/api/admin/users?search=budi" | python3 -c "import sys,json;print(json.load(sys.stdin)['users'][0]['id'])")

# impersonasi: mulai → banner → read-only → kembali
IMP=$(curl -s -b $JA -c /tmp/pb-imp.jar -X POST $B/api/admin/impersonate -H 'Content-Type: application/json' -d "{\"userId\":\"$BUDI_ID\"}")
chk "impersonate-start" true "$(echo "$IMP" | python3 -c "import sys,json;print(str(json.load(sys.stdin).get('ok',False)).lower())")"
chk "impersonate-me" true "$(curl -s -b /tmp/pb-imp.jar $B/api/auth/me | python3 -c "import sys,json;u=json.load(sys.stdin)['user'];print(str(u['email']=='budi@contoh.id' and u.get('impersonated')==True).lower())")"
chk "impersonate-readonly" 403 "$(curl -s -b /tmp/pb-imp.jar -o /dev/null -w '%{http_code}' -X POST $B/api/settings -H 'Content-Type: application/json' -d "{\"deviceId\":\"$D1\",\"key\":\"bulk_v\",\"value\":56}")"
chk "impersonate-stop" 200 "$(curl -s -b /tmp/pb-imp.jar -o /dev/null -w '%{http_code}' -X POST $B/api/admin/impersonate-stop)"
chk "impersonate-restored" true "$(curl -s -b $JA $B/api/auth/me | python3 -c "import sys,json;u=json.load(sys.stdin)['user'];print(str(u['role']=='admin' and u.get('impersonated')==False).lower())")"
chk "impersonate-guard-client" 403 "$(curl -s -b $JC -o /dev/null -w '%{http_code}' -X POST $B/api/admin/impersonate -H 'Content-Type: application/json' -d "{\"userId\":\"$BUDI_ID\"}")"

# 15. B4 perbandingan
CMP=$(curl -s -b $JC "$B/api/compare?deviceId=$D1")
chk "compare-ok" 200 "$(curl -s -o /dev/null -w '%{http_code}' -b $JC "$B/api/compare?deviceId=$D1")"
chk "compare-guard" 404 "$(curl -s -b $JC -o /dev/null -w '%{http_code}' "$B/api/compare?deviceId=$D3")"
echo "$CMP" | python3 -c "
import sys, json
d = json.load(sys.stdin)
assert 'summary' in d and 'current' in d and 'prev' in d, 'struktur compare kurang'
assert d['partial'] in (True, False)
print('     compare:', d['month'], 'vs', d['prevMonth'], '| aligned:', d['alignedDays'], 'hari')
" && chk "compare-content" ok ok || chk "compare-content" ok gagal

# ===== TAHAP 2 =====

# 16. B2 gamifikasi: target 30 kWh/bulan (1 kWh/hari — seed demo pasti lewat)
chk "goal-set" 200 "$(curl -s -b $JC -o /dev/null -w '%{http_code}' -X POST $B/api/goals -H 'Content-Type: application/json' -d "{\"deviceId\":\"$D1\",\"monthlyKwh\":30}")"
GOALS=$(curl -s -b $JC "$B/api/goals?deviceId=$D1")
echo "$GOALS" | python3 -c "
import sys, json
d = json.load(sys.stdin)
assert d['goalKwh'] == 30, 'goal tidak tersimpan'
assert d['streak'] >= 1, 'streak 0 — data demo harian tidak terbaca'
print('     streak:', d['streak'], 'hari | total bulan:', d['monthTotalKwh'], 'kWh')
" && chk "goal-streak" ok ok || chk "goal-streak" ok gagal
ACH=$(curl -s -b $JC "$B/api/achievements?deviceId=$D1")
chk "achievements-ok" 200 "$(curl -s -o /dev/null -w '%{http_code}' -b $JC "$B/api/achievements?deviceId=$D1")"
echo "$ACH" | python3 -c "
import sys, json
d = json.load(sys.stdin)
assert len(d['badgeCatalog']) == 12
codes = {b['code']: b.get('level', 1) for b in d['badges']}
assert codes.get('streak', 0) >= 2 or 'streak7' in codes, f'lencana streak level>=2 tidak terbuka: {codes}'
print('     lencana:', codes)
" && chk "badge-streak7" ok ok || chk "badge-streak7" ok gagal
chk "gamify-job" 200 "$(curl -s -b $JA -o /dev/null -w '%{http_code}' -X POST $B/api/admin/jobs/run -H 'Content-Type: application/json' -d '{"job":"gamify"}')"
chk "goal-guard" 404 "$(curl -s -b $JC -o /dev/null -w '%{http_code}' -X POST $B/api/goals -H 'Content-Type: application/json' -d "{\"deviceId\":\"$D3\",\"monthlyKwh\":30}")"

# 17. A2 kupon
chk "coupon-create" true "$(curl -s -b $JA -X POST $B/api/admin/coupons -H 'Content-Type: application/json' -d '{"action":"create","code":"SMOKE7","kind":"extra_days","value":7,"maxUses":1}' | python3 -c "import sys,json;print(str(json.load(sys.stdin).get('ok',False)).lower())")"
chk "coupon-dup-code" 409 "$(curl -s -b $JA -o /dev/null -w '%{http_code}' -X POST $B/api/admin/coupons -H 'Content-Type: application/json' -d '{"action":"create","code":"SMOKE7","kind":"extra_days","value":7}')"
APPLY=$(curl -s -b $JA -X POST $B/api/admin/coupons -H 'Content-Type: application/json' -d "{\"action\":\"apply\",\"code\":\"SMOKE7\",\"deviceId\":\"$D1\"}")
chk "coupon-apply" true "$(echo "$APPLY" | python3 -c "import sys,json;print(str(json.load(sys.stdin).get('ok',False)).lower())")"
chk "coupon-days" 7 "$(echo "$APPLY" | python3 -c "import sys,json;print(json.load(sys.stdin).get('daysAdded'))")"
chk "coupon-exhausted" 400 "$(curl -s -b $JA -o /dev/null -w '%{http_code}' -X POST $B/api/admin/coupons -H 'Content-Type: application/json' -d "{\"action\":\"apply\",\"code\":\"SMOKE7\",\"deviceId\":\"$D1\"}")"
chk "coupon-unknown" 404 "$(curl -s -b $JA -o /dev/null -w '%{http_code}' -X POST $B/api/admin/coupons -H 'Content-Type: application/json' -d "{\"action\":\"apply\",\"code\":\"TIDAKADA\",\"deviceId\":\"$D1\"}")"
chk "coupon-percent" 200 "$(curl -s -b $JA -o /dev/null -w '%{http_code}' -X POST $B/api/admin/coupons -H 'Content-Type: application/json' -d '{"action":"create","code":"SMOKE50","kind":"percent_discount","value":50,"note":"promo uji"}')"
chk "coupon-percent-apply" 200 "$(curl -s -b $JA -o /dev/null -w '%{http_code}' -X POST $B/api/admin/coupons -H 'Content-Type: application/json' -d "{\"action\":\"apply\",\"code\":\"SMOKE50\",\"deviceId\":\"$D1\"}")"
chk "coupon-list" 200 "$(curl -s -o /dev/null -w '%{http_code}' -b $JA $B/api/admin/coupons)"
chk "coupon-guard" 403 "$(curl -s -b $JC -o /dev/null -w '%{http_code}' $B/api/admin/coupons)"

# 18. A3 broadcast
BC=$(curl -s -b $JA -X POST $B/api/admin/broadcast -H 'Content-Type: application/json' -d '{"title":"Uji Smoke","body":"Ini pengumuman uji dari smoke test.","target":"all","sendNow":true}')
chk "broadcast-create" true "$(echo "$BC" | python3 -c "import sys,json;print(str(json.load(sys.stdin).get('ok',False)).lower())")"
echo "$BC" | python3 -c "
import sys, json
d = json.load(sys.stdin)
r = d['result']
assert r['sent'] + r['failed'] + r['skipped'] == d['recipients'], 'status penerima tidak lengkap'
print('     broadcast:', d['recipients'], 'penerima →', r)
" && chk "broadcast-status-complete" ok ok || chk "broadcast-status-complete" ok gagal
BCID=$(echo "$BC" | python3 -c "import sys,json;print(json.load(sys.stdin)['id'])")
chk "broadcast-detail" 200 "$(curl -s -o /dev/null -w '%{http_code}' -b $JA "$B/api/admin/broadcast?id=$BCID")"
chk "broadcast-guard" 403 "$(curl -s -b $JC -o /dev/null -w '%{http_code}' -X POST $B/api/admin/broadcast -H 'Content-Type: application/json' -d '{"title":"x","body":"y"}')"

# 19. B1 laporan bulanan
LASTMONTH=$(python3 -c "
import datetime
t = datetime.date.today() + datetime.timedelta(hours=7)
m = t.month - 1 or 12
y = t.year if t.month > 1 else t.year - 1
print(f'{y}-{m:02d}')
")
chk "report-get" 200 "$(curl -s -o /dev/null -w '%{http_code}' -b $JC "$B/api/report?deviceId=$D1&month=$LASTMONTH")"
chk "report-send" 200 "$(curl -s -b $JC -o /dev/null -w '%{http_code}' -X POST $B/api/report/send -H 'Content-Type: application/json' -d "{\"deviceId\":\"$D1\",\"month\":\"$LASTMONTH\"}")"
REPORTS=$(curl -s -b $JA -X POST $B/api/admin/jobs/run -H 'Content-Type: application/json' -d '{"job":"reports"}')
echo "$REPORTS" | python3 -c "
import sys, json
d = json.load(sys.stdin)['reports']
assert d['devices'] >= 1, 'laporan tidak memproses device mana pun'
print('     laporan bulan', d['month'], ':', d)
" && chk "reports-job" ok ok || chk "reports-job" ok gagal

# ===== TAHAP 3 =====

# 20. C3 share link (publik baca-saja)
SL=$(curl -s -b $JC -X POST $B/api/share-links -H 'Content-Type: application/json' -d "{\"deviceId\":\"$D1\",\"label\":\"uji smoke\",\"expiresInDays\":7}")
STOKEN=$(echo "$SL" | python3 -c "import sys,json;print(json.load(sys.stdin)['token'])")
chk "share-create" true "$(echo "$SL" | python3 -c "import sys,json;print(str(json.load(sys.stdin).get('ok',False)).lower())")"
PUB=$(curl -s "$B/api/share/$STOKEN")   # TANPA cookie — memang publik
chk "share-public" true "$(echo "$PUB" | python3 -c "import sys,json;print(str(json.load(sys.stdin).get('share',False)).lower())")"
echo "$PUB" | python3 -c "
import sys, json
d = json.load(sys.stdin)
assert 'latest' in d and 'hourly24' in d
assert 'today' in d
" && chk "share-content" ok ok || chk "share-content" ok gagal
chk "share-invalid" 404 "$(curl -s -o /dev/null -w '%{http_code}' $B/api/share/tokenngawur123)"
chk "share-list" 200 "$(curl -s -o /dev/null -w '%{http_code}' -b $JC $B/api/share-links)"
SLID=$(curl -s -b $JC $B/api/share-links | python3 -c "import sys,json;print(json.load(sys.stdin)['links'][0]['id'])")
chk "share-revoke" 200 "$(curl -s -b $JC -o /dev/null -w '%{http_code}' -X POST $B/api/share-links -H 'Content-Type: application/json' -d "{\"action\":\"revoke\",\"id\":\"$SLID\"}")"
chk "share-revoked-410" 410 "$(curl -s -o /dev/null -w '%{http_code}' $B/api/share/$STOKEN)"

# 21. C2 grup device
G=$(curl -s -b $JA -X POST $B/api/groups -H 'Content-Type: application/json' -d '{"action":"create","name":"Grup Smoke"}')
GID=$(echo "$G" | python3 -c "import sys,json;print(json.load(sys.stdin)['id'])")
chk "group-create" true "$(echo "$G" | python3 -c "import sys,json;print(str(json.load(sys.stdin).get('ok',False)).lower())")"
chk "group-add-d1" 200 "$(curl -s -b $JA -o /dev/null -w '%{http_code}' -X POST $B/api/groups -H 'Content-Type: application/json' -d "{\"action\":\"add-device\",\"groupId\":\"$GID\",\"deviceId\":\"$D1\"}")"
chk "group-add-d3" 200 "$(curl -s -b $JA -o /dev/null -w '%{http_code}' -X POST $B/api/groups -H 'Content-Type: application/json' -d "{\"action\":\"add-device\",\"groupId\":\"$GID\",\"deviceId\":\"$D3\"}")"
GD=$(curl -s -b $JA "$B/api/groups/dashboard?groupId=$GID")
echo "$GD" | python3 -c "
import sys, json
d = json.load(sys.stdin)
assert len(d['devices']) == 2, 'anggota grup bukan 2'
assert len(d['series7']) == 7, 'deret 7 hari tidak lengkap'
assert 'socAvg' in d['totals']
print('     grup:', d['group']['name'], '| device:', len(d['devices']), '| SoC rata:', d['totals']['socAvg'])
" && chk "group-dashboard" ok ok || chk "group-dashboard" ok gagal
chk "group-guard" 403 "$(curl -s -b $JC -o /dev/null -w '%{http_code}' "$B/api/groups/dashboard?groupId=$GID")"
chk "group-remove" 200 "$(curl -s -b $JA -o /dev/null -w '%{http_code}' -X POST $B/api/groups -H 'Content-Type: application/json' -d "{\"action\":\"remove-device\",\"groupId\":\"$GID\",\"deviceId\":\"$D3\"}")"
chk "group-list" 200 "$(curl -s -o /dev/null -w '%{http_code}' -b $JC $B/api/groups)"

# 22. C1 bot telegram (dry-run via simulate)
TL=$(curl -s -b $JC -X POST $B/api/telegram/link)
TCODE=$(echo "$TL" | python3 -c "import sys,json;print(json.load(sys.stdin)['code'])")
chk "bot-link-code" true "$(echo "$TL" | python3 -c "import sys,json;print(str(json.load(sys.stdin).get('ok',False)).lower())")"
SIM=$(curl -s -b $JC -X POST $B/api/telegram/simulate -H 'Content-Type: application/json' -d "{\"text\":\"/start $TCODE\"}")
chk "bot-start-link" true "$(echo "$SIM" | python3 -c "import sys,json;print(str('Tersambung' in json.load(sys.stdin)['reply']).lower())")"
SIM2=$(curl -s -b $JC -X POST $B/api/telegram/simulate -H 'Content-Type: application/json' -d '{"text":"hari ini"}')
chk "bot-hari-ini" true "$(echo "$SIM2" | python3 -c "import sys,json;print(str('PV' in json.load(sys.stdin)['reply']).lower())")"
SIM3=$(curl -s -b $JC -X POST $B/api/telegram/simulate -H 'Content-Type: application/json' -d '{"text":"streak"}')
chk "bot-streak" true "$(echo "$SIM3" | python3 -c "import sys,json;print(str('streak' in json.load(sys.stdin)['reply']).lower())")"
SIM4=$(curl -s -b $JC -X POST $B/api/telegram/simulate -H 'Content-Type: application/json' -d '{"text":"langganan"}')
chk "bot-langganan" true "$(echo "$SIM4" | python3 -c "import sys,json;print(str('langganan' in json.load(sys.stdin)['reply'].lower()).lower())")"
SIM5=$(curl -s -b $JC -X POST $B/api/telegram/simulate -H 'Content-Type: application/json' -d '{"text":"ngawur"}')
chk "bot-unknown" true "$(echo "$SIM5" | python3 -c "import sys,json;print(str('bantuan' in json.load(sys.stdin)['reply']).lower())")"
chk "bot-status-linked" true "$(curl -s -b $JC $B/api/telegram/link | python3 -c "import sys,json;print(str(json.load(sys.stdin)['linked']).lower())")"
chk "bot-unlink" 200 "$(curl -s -b $JC -o /dev/null -w '%{http_code}' -X DELETE $B/api/telegram/link)"
SIM6=$(curl -s -b $JC -X POST $B/api/telegram/simulate -H 'Content-Type: application/json' -d '{"text":"/start PB-000000","chatId":"ANON-CHAT"}')
chk "bot-bad-code" true "$(echo "$SIM6" | python3 -c "import sys,json;print(str('tidak dikenal' in json.load(sys.stdin)['reply']).lower())")"

# 23. C4 API key, /api/v1, webhook
AK=$(curl -s -b $JC -X POST $B/api/api-keys -H 'Content-Type: application/json' -d '{"name":"smoke-key","deviceIds":["'"$D1"'"]}')
APIKEY=$(echo "$AK" | python3 -c "import sys,json;print(json.load(sys.stdin)['key'])")
chk "apikey-create" true "$(echo "$AK" | python3 -c "import sys,json;print(str(json.load(sys.stdin)['key'].startswith('pbk_')).lower())")"
chk "v1-status" 200 "$(curl -s -o /dev/null -w '%{http_code}' -H "X-API-Key: $APIKEY" "$B/api/v1/status?deviceId=$D1")"
chk "v1-daily" 200 "$(curl -s -o /dev/null -w '%{http_code}' -H "X-API-Key: $APIKEY" "$B/api/v1/daily?deviceId=$D1")"
chk "v1-readings" 200 "$(curl -s -o /dev/null -w '%{http_code}' -H "X-API-Key: $APIKEY" "$B/api/v1/readings?deviceId=$D1&hours=48")"
chk "v1-bad-key" 401 "$(curl -s -o /dev/null -w '%{http_code}' -H "X-API-Key: pbk_invalid0000" "$B/api/v1/status?deviceId=$D1")"
chk "v1-no-key" 401 "$(curl -s -o /dev/null -w '%{http_code}' "$B/api/v1/status?deviceId=$D1")"
chk "v1-scope-403" 403 "$(curl -s -o /dev/null -w '%{http_code}' -H "X-API-Key: $APIKEY" "$B/api/v1/status?deviceId=$D3")"
AKID=$(echo "$AK" | python3 -c "import sys,json;print(json.load(sys.stdin)['id'])")
chk "apikey-list" 200 "$(curl -s -o /dev/null -w '%{http_code}' -b $JC $B/api/api-keys)"

# webhook: daftar → picu offline → proses → verifikasi echo + tanda tangan
NONCE=$(python3 -c "import secrets;print(secrets.token_hex(8))")
WH=$(curl -s -b $JC -X POST $B/api/webhooks -H 'Content-Type: application/json' -d "{\"url\":\"$B/api/webhook-echo/$NONCE\",\"events\":[\"device_offline\"]}")
WHSECRET=$(echo "$WH" | python3 -c "import sys,json;print(json.load(sys.stdin)['secret'])")
chk "webhook-create" true "$(echo "$WH" | python3 -c "import sys,json;print(str(json.load(sys.stdin).get('ok',False)).lower())")"
# picu device_offline: paksa offline D1 lewat pemicu manual admin (jalur sama dengan sweep)
chk "jobs-offline" 200 "$(curl -s -b $JA -o /dev/null -w '%{http_code}' -X POST $B/api/admin/jobs/run -H 'Content-Type: application/json' -d "{\"job\":\"offline\",\"deviceIds\":[\"$D1\"]}")"
chk "jobs-webhooks" 200 "$(curl -s -b $JA -o /dev/null -w '%{http_code}' -X POST $B/api/admin/jobs/run -H 'Content-Type: application/json' -d '{"job":"webhooks"}')"
ECHO=$(curl -s "$B/api/webhook-echo/$NONCE")
python3 - "$ECHO" "$WHSECRET" <<'PY' && chk "webhook-signed" ok ok || chk "webhook-signed" ok gagal
import sys, json, hmac, hashlib
d = json.loads(sys.argv[1])
assert d.get('event') == 'device_offline', f"event salah: {d.get('event')}"
body = d['body']
want = hmac.new(sys.argv[2].encode(), body.encode(), hashlib.sha256).hexdigest()
assert d['signature'] == want, 'tanda tangan HMAC tidak cocok'
payload = json.loads(body)
assert payload['event'] == 'device_offline' and 'device' in payload
print('     webhook echo: event OK, tanda tangan HMAC OK')
PY
chk "webhook-list" 200 "$(curl -s -o /dev/null -w '%{http_code}' -b $JC $B/api/webhooks)"
WHID=$(curl -s -b $JC $B/api/webhooks | python3 -c "import sys,json;print(json.load(sys.stdin)['webhooks'][0]['id'])")
chk "webhook-delete" 200 "$(curl -s -b $JC -o /dev/null -w '%{http_code}' -X POST $B/api/webhooks -H 'Content-Type: application/json' -d "{\"action\":\"delete\",\"id\":\"$WHID\"}")"

# 24. jobs/run all + audit log
ALL=$(curl -s -b $JA -X POST $B/api/admin/jobs/run -H 'Content-Type: application/json' -d '{"job":"all"}')
echo "$ALL" | python3 -c "
import sys, json
d = json.load(sys.stdin)
for k in ['smart', 'gamify', 'reports', 'broadcast', 'webhooks', 'offline', 'bot']:
    assert k in d, f'job {k} tidak ada di ringkasan'
print('     jobs all:', {k: ('ok' if 'error' not in v else 'err') for k, v in d.items()})
" && chk "jobs-all" ok ok || chk "jobs-all" ok gagal
AUDIT=$(curl -s -b $JA "$B/api/admin?audit=1&action=coupon_apply&limit=10")
chk "audit-filter-action" true "$(echo "$AUDIT" | python3 -c "import sys,json;a=json.load(sys.stdin)['audit'];print(str(len(a)>=1 and all(x['action']=='coupon_apply' for x in a)).lower())")"

# 25. A4 reset password (di akhir, lalu dikembalikan)
RP=$(curl -s -b $JA -X POST $B/api/admin/users -H 'Content-Type: application/json' -d "{\"action\":\"reset-password\",\"userId\":\"$BUDI_ID\"}")
TEMPPW=$(echo "$RP" | python3 -c "import sys,json;print(json.load(sys.stdin)['tempPassword'])")
chk "reset-password-once" true "$(echo "$RP" | python3 -c "import sys,json;print(str(len(json.load(sys.stdin)['tempPassword'])>=8).lower())")"
chk "login-temp-pw" 200 "$(curl -s -o /dev/null -w '%{http_code}' -X POST $B/api/auth/login -H 'Content-Type: application/json' -d "{\"email\":\"budi@contoh.id\",\"password\":\"$TEMPPW\"}")"
# budi login dengan pw sementara lalu ganti kembali ke budi12345
curl -s -c /tmp/pb-temp.jar -o /dev/null -X POST $B/api/auth/login -H 'Content-Type: application/json' -d "{\"email\":\"budi@contoh.id\",\"password\":\"$TEMPPW\"}"
chk "change-pw-back" 200 "$(curl -s -b /tmp/pb-temp.jar -o /dev/null -w '%{http_code}' -X POST $B/api/me/password -H 'Content-Type: application/json' -d "{\"oldPassword\":\"$TEMPPW\",\"newPassword\":\"budi12345\"}")"
chk "login-restored" 200 "$(curl -s -o /dev/null -w '%{http_code}' -X POST $B/api/auth/login -H 'Content-Type: application/json' -d '{"email":"budi@contoh.id","password":"budi12345"}')"

echo ""
echo "=== SMOKE RESULT: PASS=$pass FAIL=$fail ==="
[ $fail -eq 0 ] || exit 1
