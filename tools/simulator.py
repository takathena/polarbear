#!/usr/bin/env python3
"""
PolarBear — simulator gateway ESP32 (untuk testing manual).

Meniru firmware generik MicroPython (PRD F-4):
  - polling input register tiap siklus → kirim POST /api/ingest (X-Device-Token)
  - dua mode payload: raw arrays (kontrak v2) atau legacy decoded
  - menerima antrean command dari server → eksekusi → lapor read-back (cmd_results)
  - menghormati HTTP 402 (langganan habis)

Pakai:
  python3 tools/simulator.py --url https://domainanda.com --token pb_XXXX [--legacy] [--interval 60]
Tanpa argumen → pakai env PB_SERVER_URL + PB_TOKEN.
"""
import argparse
import json
import math
import os
import random
import sys
import time
import urllib.error
import urllib.request

def http_json(url, token, payload, timeout=10):
    req = urllib.request.Request(
        url + "/api/ingest",
        data=json.dumps(payload).encode(),
        headers={"Content-Type": "application/json", "X-Device-Token": token},
        method="POST",
    )
    try:
        with urllib.request.urlopen(req, timeout=timeout) as r:
            return r.status, json.loads(r.read().decode() or "{}")
    except urllib.error.HTTPError as e:
        try:
            return e.code, json.loads(e.read().decode() or "{}")
        except Exception:
            return e.code, {}
    except Exception as e:
        return 0, {"error": str(e)}

def u32pair(v):
    u = v & 0xFFFFFFFF
    return [(u >> 16) & 0xFFFF, u & 0xFFFF]

def gen_input_raw(minute, soc, soc_state, cloud=0.75, pv_peak=4300):
    """Bangun 90 input register Growatt-style dari kondisi simulasi."""
    g = [0] * 90
    sun = max(0.0, math.sin(math.pi * ((minute - 350) / (1090 - 350)))) if 350 < minute < 1090 else 0.0
    pv_w = int(pv_peak * sun * cloud * (0.95 + 0.1 * random.random()))
    load_w = int(250 + 200 * abs(math.sin(minute / 97)) + (90 if random.random() < 0.1 else 0))
    pv1 = int(pv_w * 0.6); pv2 = pv_w - pv1
    batt_w = soc_state.get("batt", -300 if sun > 0.4 else 180)
    h, l = u32pair(pv1 * 10); g[3], g[4] = h, l
    h, l = u32pair(pv2 * 10); g[5], g[6] = h, l
    g[1] = 310; g[2] = 310                       # pv v *0.1 → 31.0 V
    h, l = u32pair(load_w * 10); g[9], g[10] = h, l
    g[17] = 4800                                  # bat_v 48.00 V
    g[18] = int(soc)
    g[20] = 2281                                  # grid_v 228.1
    g[22] = 2300                                  # out_v 230.0
    g[25] = int((31 + 8 * sun) * 10)              # inv_temp
    h, l = u32pair(0); g[36], g[37] = h, l        # acin_w 0 (off-grid)
    h, l = u32pair(batt_w * 10); g[77], g[78] = h, l
    return g

def simulate_next(now_soc, minute, dt_min=60/60):
    """State baterai sederhana: soc naik saat PV surplus, turun saat malam."""
    sun = max(0.0, math.sin(math.pi * ((minute - 350) / (1090 - 350)))) if 350 < minute < 1090 else 0.0
    if sun > 0.3:
        now_soc = min(100.0, now_soc + 1.2)
        batt = -420
    else:
        now_soc = max(15.0, now_soc - 0.9)
        batt = 220
    return now_soc, batt

def main():
    ap = argparse.ArgumentParser(description="PolarBear ESP32 simulator")
    ap.add_argument("--url", default=os.environ.get("PB_SERVER_URL", "http://localhost:8080"))
    ap.add_argument("--token", default=os.environ.get("PB_TOKEN", ""))
    ap.add_argument("--legacy", action="store_true", help="kirim payload legacy decoded")
    ap.add_argument("--interval", type=int, default=60, help="detik antar ingest (default 60)")
    args = ap.parse_args()
    if not args.token:
        print("token wajib: --token pb_... atau env PB_TOKEN", file=sys.stderr)
        sys.exit(1)

    print(f"Simulator PolarBear → {args.url}  token {args.token[:8]}…  interval {args.interval}s  mode={'legacy' if args.legacy else 'raw'}")
    soc = 60.0
    tick = 0
    while True:
        tick += 1
        now = time.time() + 7 * 3600  # WIB
        hh, mm = int(now // 3600 % 24), int(now // 60 % 60)
        minute = hh * 60 + mm
        soc, batt = simulate_next(soc, minute)
        pv_w = int(4300 * max(0.0, math.sin(math.pi * ((minute - 350) / (1090 - 350)))) if 350 < minute < 1090 else 0)

        common = {
            "interval_sec": args.interval,
            "device_ts": int(time.time()),                      # v4 (P1-2): waktu device
            "payload_id": f"sim-{tick}-{int(time.time())}",     # v4 (P1-3): idempotensi
        }
        if args.legacy:
            payload = {
                "pvW": pv_w, "loadW": 260 + (90 if random.random() < 0.1 else 0),
                "battW": batt, "soc": round(soc), "gridW": 0, "tempC": 30 + int(7 * (pv_w / 4300)),
                **common,
            }
        else:
            payload = {
                "ok": True, "slave": 1, "error": None,
                "input_raw": gen_input_raw(minute, soc, {"batt": batt}),
                "holding_raw": [1, 0, 0, 22, 5, 4, 22, 1, 10, 564, 540, 460],
                **common,
            }

        status, resp = http_json(args.url, args.token, payload)
        if status == 200:
            cmds = resp.get("commands", [])
            for c in cmds:
                # eksekusi FC6 + read-back (simulasi: selalu OK)
                print(f"  [cmd] reg {c['reg']} ← {c['value']} ({c.get('id','')[:8]}…) → read-back OK")
                time.sleep(1)
            results = [{"id": c["id"], "ok": True, "readback": c["value"]} for c in cmds]
            if results:
                payload["cmd_results"] = results
                s2, r2 = http_json(args.url, args.token, payload)
                print(f"  [ack] {len(results)} command dikonfirmasi ({s2})")
            print(f"  [ingest] 200 OK  pv={pv_w}W soc={round(soc)}% batt={batt}W")
        elif status == 402:
            print("  [ingest] 402 — langganan habis. Kosongkan buffer, backoff 1 jam (PRD F-6).")
            time.sleep(3600)
            continue
        elif status == 401:
            print("  [ingest] 401 — token salah/revoked. Cek token.", file=sys.stderr)
            time.sleep(10)
            continue
        else:
            print(f"  [ingest] HTTP {status} — coba lagi {args.interval}s", file=sys.stderr)

        time.sleep(args.interval)

if __name__ == "__main__":
    main()
