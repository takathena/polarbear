#!/usr/bin/env bash
# PolarBear smoke test — jalankan saat dev server aktif di :3000
set -e
B="http://127.0.0.1:3100"
JA=/tmp/pb-admin.jar; JC=/tmp/pb-client.jar
rm -f $JA $JC
pass=0; fail=0
chk() { # chk <nama> <expect> <actual>
  if [ "$2" = "$3" ]; then echo "PASS $1 ($3)"; pass=$((pass+1)); else echo "FAIL $1 expect=$2 got=$3"; fail=$((fail+1)); fi
}

# 1. auth tanpa login → 401
chk "me-anon" 401 "$(curl -s -o /dev/null -w '%{http_code}' $B/api/auth/me)"
chk "meta-anon" 401 "$(curl -s -o /dev/null -w '%{http_code}' $B/api/meta)"
chk "devices-anon" 401 "$(curl -s -o /dev/null -w '%{http_code}' $B/api/devices)"

# 2. login salah → 401
chk "login-bad" 401 "$(curl -s -o /dev/null -w '%{http_code}' -X POST $B/api/auth/login -H 'Content-Type: application/json' -d '{"email":"owner@polarbear.id","password":"salah"}')"

# 3. login admin & client
chk "login-admin" 200 "$(curl -s -c $JA -o /dev/null -w '%{http_code}' -X POST $B/api/auth/login -H 'Content-Type: application/json' -d '{"email":"owner@polarbear.id","password":"polarbear123"}')"
chk "login-client" 200 "$(curl -s -c $JC -o /dev/null -w '%{http_code}' -X POST $B/api/auth/login -H 'Content-Type: application/json' -d '{"email":"budi@contoh.id","password":"budi12345"}')"
chk "me-admin" 200 "$(curl -s -b $JA -o /dev/null -w '%{http_code}' $B/api/auth/me)"

# 4. scoping
ADMIN_DEVICES=$(curl -s -b $JA $B/api/devices | python3 -c "import sys,json;print(len(json.load(sys.stdin)['devices']))")
CLIENT_DEVICES=$(curl -s -b $JC $B/api/devices | python3 -c "import sys,json;print(len(json.load(sys.stdin)['devices']))")
chk "devices-admin-3" 3 "$ADMIN_DEVICES"
chk "devices-client-2" 2 "$CLIENT_DEVICES"   # device Deye tanpa sub tidak tampil untuk client (DR-02)

# client tidak bisa akses admin
chk "admin-guard" 403 "$(curl -s -b $JC -o /dev/null -w '%{http_code}' -X POST $B/api/admin -H 'Content-Type: application/json' -d '{"action":"update-settings"}')"
chk "admin-get-guard" 403 "$(curl -s -b $JC -o /dev/null -w '%{http_code}' $B/api/admin)"

# dashboard client scoping: device Deye (id ke-3) harus 404 utk client
D3=$(curl -s -b $JA $B/api/devices | python3 -c "import sys,json;d=json.load(sys.stdin)['devices'];print([x['id'] for x in d if x['owner'] is None][0])")
D1=$(curl -s -b $JC $B/api/devices | python3 -c "import sys,json;print(json.load(sys.stdin)['devices'][0]['id'])")
chk "dash-client-other-device" 404 "$(curl -s -b $JC -o /dev/null -w '%{http_code}' "$B/api/dashboard?deviceId=$D3")"
chk "dash-client-own" 200 "$(curl -s -b $JC -o /dev/null -w '%{http_code}' "$B/api/dashboard?deviceId=$D1")"

# rate + proyeksi F10 ada
RATE=$(curl -s -b $JC "$B/api/dashboard?deviceId=$D1" | python3 -c "import sys,json;d=json.load(sys.stdin);print(int(d['rate']),d['projHematKwh'] is not None,'monthPrev' if 'monthPrevHematKwh' in d else 'x')")
echo "     dashboard: rate/proj/monthPrev = $RATE"

# 5. ingest — kontrak PRD §10.1
TOKEN=$(curl -s -b $JA -X POST $B/api/admin -H 'Content-Type: application/json' -d "{\"action\":\"reveal-token\",\"deviceId\":\"$D1\"}" | python3 -c "import sys,json;print(json.load(sys.stdin)['token'])")
chk "ingest-no-token" 401 "$(curl -s -o /dev/null -w '%{http_code}' -X POST $B/api/ingest -H 'Content-Type: application/json' -d '{}')"
chk "ingest-bad-token" 401 "$(curl -s -o /dev/null -w '%{http_code}' -X POST $B/api/ingest -H 'X-Device-Token: pb_XXXX' -H 'Content-Type: application/json' -d '{}')"

# raw arrays (kontrak terkunci) — 90 input register (u32/s32 = HIGH word dulu, sesuai firmware u32(h,l)=(h<<16)|l)
python3 - "$TOKEN" > /tmp/pb-ingest-raw.json <<'PY'
import json,sys,math
token=sys.argv[1]
g=[0]*90
m=14*60+30  # 14:30 WIB-ish
sun=max(0.0,math.sin(math.pi*((m-350)/(1090-350))))
def u32pair(v):
    u=v & 0xFFFFFFFF
    return [(u>>16)&0xFFFF, u&0xFFFF]
g[1]=310; g[2]=310
h,l=u32pair(int(2000*sun*10)); g[3]=h; g[4]=l   # pv1_w ~1594W
h,l=u32pair(int(1200*sun*10)); g[5]=h; g[6]=l   # pv2_w ~956W
h,l=u32pair(9000); g[9]=h; g[10]=l              # out_w 900W
g[17]=48; g[18]=64                              # bat_v 48.0, soc 64
g[20]=2281                                      # grid_v 228.1
g[25]=390                                       # inv_temp 39.0
h,l=u32pair(2500); g[36]=h; g[37]=l             # acin_w 250W
h,l=u32pair(-3000); g[77]=h; g[78]=l            # bat_w -300W (charging)
print(json.dumps({"ok":True,"slave":1,"input_raw":g,"holding_raw":[1,0,0,22,5,4,22,1,10,564,540,460],"error":None}))
PY
ING=$(curl -s -w '\n%{http_code}' -X POST $B/api/ingest -H "X-Device-Token: $TOKEN" -H 'Content-Type: application/json' --data @/tmp/pb-ingest-raw.json)
chk "ingest-raw" 200 "$(echo "$ING" | tail -1)"
RID=$(echo "$ING" | head -1 | python3 -c "import sys,json;print(json.load(sys.stdin)['readingId'])")
echo "     ingest resp: $(echo "$ING" | head -1)"

# legacy decoded (mode transisi R-05)
chk "ingest-legacy" 200 "$(curl -s -o /dev/null -w '%{http_code}' -X POST $B/api/ingest -H "X-Device-Token: $TOKEN" -H 'Content-Type: application/json' -d '{"pvW":1800,"loadW":520,"battW":-260,"soc":70,"gridW":0,"tempC":31,"interval_sec":300}')"

# nilai decode raw benar? (pv≈2550 batt=-300 soc=64 batV=48.0 gridV=228.1 gridW=250 temp=39)
DECODED=$(DATABASE_URL="file:/home/z/my-project/db/polarbear.db" node -e "
const {PrismaClient}=require('@prisma/client');const db=new PrismaClient();
(async()=>{
  const r=await db.reading.findUnique({where:{id:'$RID'}});
  console.log(r?[Math.round(r.pvW),Math.round(r.battW),r.soc,r.batV,r.gridV,Math.round(r.gridW),r.tempC].join(','):'NONE');
  await db.\$disconnect();
})()")
echo "     decoded raw = $DECODED (harusnya 2550,-300,64,48,228.1,250,39)"

# helper: device ack semua command pending (simulasi read-back OK)
ack_pending() {
  PIDS=$(curl -s -b $JA "$B/api/device-settings?deviceId=$D1" | python3 -c "import sys,json;print(','.join([c['id'] for c in json.load(sys.stdin).get('pending',[])]))")
  if [ -n "$PIDS" ]; then
    RES=$(python3 -c "import json,sys;print(json.dumps({'pvW':500,'loadW':300,'battW':-50,'soc':73,'gridW':0,'tempC':30,'cmd_results':[{'id':i,'ok':True,'readback':None} for i in '$PIDS'.split(',')]}))")
    curl -s -o /dev/null -X POST $B/api/ingest -H "X-Device-Token: $TOKEN" -H 'Content-Type: application/json' -d "$RES"
  fi
}
ack_pending

# 6. 402 expired → lalu restore (F-6/DR-02)
curl -s -b $JA -X POST $B/api/admin -H 'Content-Type: application/json' -d "{\"action\":\"simulate-expire\",\"deviceId\":\"$D1\"}" > /dev/null
chk "ingest-402" 402 "$(curl -s -o /dev/null -w '%{http_code}' -X POST $B/api/ingest -H "X-Device-Token: $TOKEN" -H 'Content-Type: application/json' -d '{"pvW":10,"loadW":10,"battW":0,"soc":50,"gridW":0,"tempC":30}')"
curl -s -b $JA -X POST $B/api/admin -H 'Content-Type: application/json' -d "{\"action\":\"restore-subscription\",\"deviceId\":\"$D1\"}" > /dev/null
chk "ingest-restored" 200 "$(curl -s -o /dev/null -w '%{http_code}' -X POST $B/api/ingest -H "X-Device-Token: $TOKEN" -H 'Content-Type: application/json' -d '{"pvW":1200,"loadW":480,"battW":-100,"soc":72,"gridW":0,"tempC":30}')"

# 7. settings write: validasi + danger + rate limit + ack device (F-5/DR-24)
ack_pending
chk "write-out-of-range" 400 "$(curl -s -b $JC -o /dev/null -w '%{http_code}' -X POST $B/api/settings -H 'Content-Type: application/json' -d "{\"deviceId\":\"$D1\",\"key\":\"ac_charge_max_a\",\"value\":500}")"
chk "write-danger-noconfirm" 428 "$(curl -s -b $JC -o /dev/null -w '%{http_code}' -X POST $B/api/settings -H 'Content-Type: application/json' -d "{\"deviceId\":\"$D1\",\"key\":\"ac_charge_max_a\",\"value\":12}")"
W1=$(curl -s -w '\n%{http_code}' -b $JC -X POST $B/api/settings -H 'Content-Type: application/json' -d "{\"deviceId\":\"$D1\",\"key\":\"ac_charge_max_a\",\"value\":12,\"confirmDanger\":true}")
chk "write-danger-confirm" 200 "$(echo "$W1" | tail -1)"
echo "     write resp: $(echo "$W1" | head -1)"
chk "write-ratelimited" 429 "$(curl -s -b $JC -o /dev/null -w '%{http_code}' -X POST $B/api/settings -H 'Content-Type: application/json' -d "{\"deviceId\":\"$D1\",\"key\":\"buzzer\",\"value\":false}")"
sleep 11
ack_pending
chk "write-common" 200 "$(curl -s -b $JC -o /tmp/pb-w2.json -w '%{http_code}' -X POST $B/api/settings -H 'Content-Type: application/json' -d "{\"deviceId\":\"$D1\",\"key\":\"buzzer\",\"value\":false}")"
sleep 1
ack_pending
RECENT=$(curl -s -b $JC "$B/api/device-settings?deviceId=$D1" | python3 -c "import sys,json;r=json.load(sys.stdin)['recent'];print(r[0]['label'],r[0]['status']) if r else print('kosong')")
echo "     recent command: $RECENT (harusnya ack_ok)"

# client write device lain → 404 (scoping)
D2=$(curl -s -b $JA $B/api/devices | python3 -c "import sys,json;d=json.load(sys.stdin)['devices'];print([x['id'] for x in d if x['serial'].startswith('GW6K')][0])")
curl -s -b $JA -X POST $B/api/admin -H 'Content-Type: application/json' -d "{\"action\":\"simulate-expire\",\"deviceId\":\"$D2\"}" > /dev/null
chk "write-other-device-expired" 404 "$(curl -s -b $JC -o /dev/null -w '%{http_code}' -X POST $B/api/settings -H 'Content-Type: application/json' -d "{\"deviceId\":\"$D2\",\"key\":\"buzzer\",\"value\":false}")"
curl -s -b $JA -X POST $B/api/admin -H 'Content-Type: application/json' -d "{\"action\":\"restore-subscription\",\"deviceId\":\"$D2\"}" > /dev/null

# 8. export CSV + audit
chk "export-csv" 200 "$(curl -s -b $JC -o /dev/null -w '%{http_code}' "$B/api/export?deviceId=$D1&type=daily")"
AUDIT=$(curl -s -b $JA "$B/api/admin?audit=1&limit=10" | python3 -c "import sys,json;print(len(json.load(sys.stdin)['audit']))")
echo "     audit rows: $AUDIT"

# 9. geocode (butuh internet)
GEO=$(curl -s -b $JC "$B/api/geocode?q=Depok" | python3 -c "import sys,json;print(len(json.load(sys.stdin)['results']))")
echo "     geocode results: $GEO"

echo "================================"
echo "PASS=$pass FAIL=$fail"
[ $fail -eq 0 ] && echo "ALL GREEN" || echo "ADA YANG GAGAL"
