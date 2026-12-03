# PolarBear Gateway — firmware ESP32 (MicroPython) v3 — SATU FILE
#
# Alur:
#   1) SERVER_URL dan DEVICE_TOKEN diisi DI SINI (kode), bukan di portal.
#   2) Pertama kali: portal WiFi terbuka -> isi SSID + password saja.
#   3) Setelah tersimpan, device reboot, konek WiFi. Kalau sudah tersambung,
#      portal TIDAK terbuka lagi.
#   4) Butuh ganti WiFi saat device sudah jalan: tahan tombol BOOT >= 3 detik.
#
# Wiring (MAX485 / MAX3485):
#   ESP32 GPIO17 (TX) -> DI
#   ESP32 GPIO16 (RX) <- RO
#   ESP32 GPIO4       -> DE + RE (disatukan)
#   GND ESP32         -> GND modul RS485 (wajib)
#   A/B modul RS485   -> A/B inverter (tukar bila timeout)
#
# Upload: cukup main.py (+ config.json dibuat otomatis oleh portal).
# Untuk tes kabel/inverter tanpa WiFi: set SELFTEST = True lalu reset.

import network, socket, select, time, json, machine, gc, os, binascii
from machine import UART, Pin

try:
    import urequests as requests
except ImportError:
    import requests

# ================== EDIT DI SINI ==================
SERVER_URL = "http://10.10.66.10:3000"        # base URL server PolarBear
DEVICE_TOKEN = "pb_GANTI_DENGAN_TOKEN"        # token dari Admin -> Onboarding

SLAVE_CANDIDATES = [1, 11]                     # alamat Modbus inverter
POLL_MS = 5000                                 # interval kirim (ms)
HOLDING_EVERY = 5                              # baca holding tiap N siklus
BAUD = 9600
UART_TX = 17
UART_RX = 16
DE_RE_PIN = 4                                  # None bila modul auto-direction
MIN_GAP_MS = 900
HTTP_TIMEOUT = 8
DEBUG = True
SELFTEST = False                               # True = tes Modbus saja, tanpa WiFi
# ===================================================

CONFIG_FILE = "config.json"
AP_PREFIX = "PolarBear-"
BTN_PIN = 0
HOLD_MS = 3000
PORTAL_TIMEOUT_MS = 15 * 60 * 1000
IP_BYTES = b"\xc0\xa8\x04\x01"                 # 192.168.4.1


def log(*a):
    if DEBUG:
        print(*a)


# ---------- konfigurasi WiFi (hanya SSID + password) ----------
def load_wifi():
    try:
        with open(CONFIG_FILE) as f:
            d = json.load(f)
        return str(d.get("wifi_ssid", "")), str(d.get("wifi_pass", ""))
    except Exception:
        return "", ""


def save_wifi(ssid, password):
    d = {}
    try:
        with open(CONFIG_FILE) as f:
            d = json.load(f)
    except Exception:
        pass
    d["wifi_ssid"] = ssid
    d["wifi_pass"] = password
    with open(CONFIG_FILE, "w") as f:
        f.write(json.dumps(d))


# ---------- tombol BOOT ----------
_btn = Pin(BTN_PIN, Pin.IN, Pin.PULL_UP)
_press_start = None


def poll_boot_button(hold_ms=HOLD_MS):
    global _press_start
    now = time.ticks_ms()
    if _btn.value() == 0:
        if _press_start is None:
            _press_start = now
        elif time.ticks_diff(now, _press_start) >= hold_ms:
            _press_start = None
            return True
    else:
        _press_start = None
    return False


# ---------- UART / RS485 ----------
_uart_kw = dict(baudrate=BAUD, tx=UART_TX, rx=UART_RX, bits=8, parity=None, stop=1)
try:
    uart = UART(2, rxbuf=1024, **_uart_kw)
except TypeError:
    uart = UART(2, **_uart_kw)

de_re = Pin(DE_RE_PIN, Pin.OUT, value=0) if DE_RE_PIN is not None else None

slave_id = SLAVE_CANDIDATES[0]
_last_cmd = time.ticks_ms()

# Register holding yang boleh ditulis (sesuai profil Growatt SPF di server).
WRITE_ALLOWED = {
    1: (0, 2), 2: (0, 2), 3: (0, 23), 4: (0, 23), 5: (0, 23), 6: (0, 23),
    22: (0, 1), 34: (10, 130), 35: (500, 580), 36: (500, 560), 37: (444, 514),
}

try:
    wdt = machine.WDT(timeout=60000)
except Exception:
    wdt = None


def feed():
    if wdt:
        wdt.feed()


def crc16(data):
    crc = 0xFFFF
    for b in data:
        crc ^= b
        for _ in range(8):
            crc = (crc >> 1) ^ 0xA001 if crc & 1 else crc >> 1
    return crc


def _txrx(req, resp_len, timeout_ms=700):
    global _last_cmd
    wait = MIN_GAP_MS - time.ticks_diff(time.ticks_ms(), _last_cmd)
    if wait > 0:
        time.sleep_ms(wait)
    while uart.any():
        uart.read()

    frame = req + crc16(req).to_bytes(2, "little")
    if de_re is not None:
        de_re.value(1)
    uart.write(frame)
    try:
        uart.flush()
    except AttributeError:
        time.sleep_ms(len(frame) * 2 + 5)
    time.sleep_ms(2)
    if de_re is not None:
        de_re.value(0)

    buf = b""
    t0 = time.ticks_ms()
    while time.ticks_diff(time.ticks_ms(), t0) < timeout_ms:
        if uart.any():
            buf += uart.read() or b""
            if len(buf) >= resp_len:
                break
            if len(buf) >= 5 and buf[1] & 0x80:
                break
        time.sleep_ms(5)
    _last_cmd = time.ticks_ms()

    if len(buf) < 5:
        raise OSError("timeout modbus")
    if crc16(buf[:-2]) != int.from_bytes(buf[-2:], "little"):
        raise OSError("CRC salah")
    if buf[1] & 0x80:
        raise OSError("exception modbus %d" % buf[2])
    return buf


def read_regs(fc, addr, count):
    req = bytes([slave_id, fc, addr >> 8, addr & 0xFF, count >> 8, count & 0xFF])
    buf = _txrx(req, 5 + 2 * count)
    return [(buf[3 + 2 * i] << 8) | buf[4 + 2 * i] for i in range(count)]


def read_retry(fc, addr, count, tries=2):
    for i in range(tries):
        try:
            return read_regs(fc, addr, count)
        except OSError:
            if i == tries - 1:
                raise


def write_reg(addr, val):
    req = bytes([slave_id, 6, addr >> 8, addr & 0xFF, val >> 8, val & 0xFF])
    _txrx(req, 8)


def read_input_all():
    """90 input register (FC04) alamat 0..89, urutan = indeks decoder server."""
    ir = read_retry(4, 0, 45)
    try:
        ir += read_retry(4, 45, 45)
    except OSError:
        ir += [0] * 45
    return ir


def read_holding_all():
    """45 holding register (FC03) alamat 0..44."""
    return read_retry(3, 0, 45)


def detect_slave():
    global slave_id
    for sid in SLAVE_CANDIDATES:
        slave_id = sid
        try:
            read_regs(4, 0, 1)
            log("Inverter menjawab di alamat", sid)
            return True
        except OSError as e:
            log("Alamat", sid, "gagal:", e)
        feed()
    slave_id = SLAVE_CANDIDATES[0]
    return False


# ---------- WiFi ----------
def wifi_connect(ssid, password, timeout_ms=15000):
    wlan = network.WLAN(network.STA_IF)
    wlan.active(True)
    if wlan.isconnected():
        return wlan
    log("Konek WiFi ke", ssid, "...")
    try:
        wlan.connect(ssid, password)
    except Exception as e:
        log("wlan.connect gagal:", e)
    t0 = time.ticks_ms()
    while not wlan.isconnected():
        if time.ticks_diff(time.ticks_ms(), t0) > timeout_ms:
            log("WiFi gagal tersambung.")
            return wlan
        feed()
        time.sleep_ms(500)
    log("WiFi OK:", wlan.ifconfig())
    return wlan


# ---------- HTTP ----------
def _api_url():
    u = SERVER_URL.rstrip("/")
    return u if u.endswith("/api/ingest") else u + "/api/ingest"


def post(payload):
    headers = {"Content-Type": "application/json", "X-Device-Token": DEVICE_TOKEN}
    body = json.dumps(payload)
    try:
        r = requests.post(_api_url(), data=body, headers=headers, timeout=HTTP_TIMEOUT)
    except TypeError:  # urequests lama tanpa timeout
        r = requests.post(_api_url(), data=body, headers=headers)
    try:
        status = r.status_code
        try:
            obj = json.loads(r.text or "{}")
        except Exception:
            obj = None
        return status, obj
    finally:
        r.close()


offline_buffer = []


def enqueue(payload):
    if len(offline_buffer) < 10:
        offline_buffer.append(payload)
    gc.collect()


# ---------- eksekusi perintah tulis ----------
def run_cmd(c):
    res = {"id": c.get("id"), "ok": False, "readback": None, "error": None}
    try:
        reg = int(c["reg"])
        val = int(c["value"])
        if reg not in WRITE_ALLOWED:
            raise ValueError("register %d tidak diizinkan" % reg)
        lo, hi = WRITE_ALLOWED[reg]
        if not lo <= val <= hi:
            raise ValueError("nilai %d di luar rentang %d-%d" % (val, lo, hi))

        write_reg(reg, val)
        feed()
        time.sleep_ms(1000)

        ok = False
        rb = None
        for attempt in range(3):
            feed()
            rb = read_retry(3, reg, 1)[0]
            res["readback"] = rb
            if rb == val:
                ok = True
                break
            log("  read-back beda (%d/3): minta %d, dapat %d" % (attempt + 1, val, rb))
            time.sleep_ms(500)
        res["ok"] = ok
        if not ok:
            res["error"] = "inverter tidak menerima setelah 3x (read-back %s)" % rb
    except Exception as e:
        res["error"] = str(e)
    log("Perintah:", res)
    return res


# ---------- captive portal (khusus WiFi) ----------
def _esc(s):
    return (str(s).replace("&", "&amp;").replace("<", "&lt;")
            .replace(">", "&gt;").replace('"', "&quot;"))


def _unquote(s):
    s = s.replace("+", " ")
    out = []
    i = 0
    while i < len(s):
        c = s[i]
        if c == "%" and i + 2 < len(s):
            try:
                out.append(chr(int(s[i + 1:i + 3], 16)))
                i += 3
                continue
            except ValueError:
                pass
        out.append(c)
        i += 1
    return "".join(out)


def _parse_qs(body):
    d = {}
    for pair in body.split("&"):
        if not pair:
            continue
        k, _, v = pair.partition("=")
        d[_unquote(k)] = _unquote(v)
    return d


PAGE = """<!doctype html><html lang="id"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>PolarBear Setup WiFi</title><style>
body{font-family:system-ui,-apple-system,sans-serif;background:#fafafa;color:#111;margin:0;padding:24px}
.card{max-width:400px;margin:0 auto;background:#fff;border:1px solid #ddd;border-radius:16px;padding:20px}
h1{font-size:18px;margin:0 0 4px}p.sub{font-size:12px;color:#666;margin:0 0 18px}
label{display:block;font-size:12px;color:#444;margin:12px 0 4px}
input{width:100%;box-sizing:border-box;padding:10px 12px;border:1px solid #ccc;border-radius:10px;font-size:14px}
button{margin-top:18px;width:100%;padding:12px;border:0;border-radius:10px;background:#111;color:#fff;font-size:14px;font-weight:600}
.note{font-size:11px;color:#777;margin-top:14px;line-height:1.5}
</style></head><body><div class="card">
<h1>PolarBear Gateway</h1>
<p class="sub">Setup WiFi<br>AP: __AP__ &middot; http://__IP__</p>
<form method="POST" action="/save" autocomplete="off">
<label>Nama WiFi (SSID)</label>
<input name="wifi_ssid" value="__SSID__" required>
<label>Password WiFi</label>
<input name="wifi_pass" type="password" placeholder="kosongkan bila WiFi tanpa password">
<button type="submit">Simpan &amp; reboot</button>
</form>
<p class="note">Server URL dan token device sudah diatur di dalam kode firmware, jadi tidak perlu diisi di sini.</p>
</div></body></html>"""

OK_PAGE = """<!doctype html><html><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1"><title>Tersimpan</title></head>
<body style="font-family:system-ui;padding:32px;text-align:center">
<h2>WiFi tersimpan</h2><p>Device akan reboot dan mencoba terhubung.</p></body></html>"""

ERR_PAGE = """<!doctype html><html><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1"><title>Gagal</title></head>
<body style="font-family:system-ui;padding:32px;text-align:center">
<h2>SSID kosong</h2><p>Nama WiFi wajib diisi.</p></body></html>"""


def _resp(conn, status, body, extra=""):
    b = body.encode()
    conn.send(("HTTP/1.1 %s\r\nContent-Type: text/html; charset=utf-8\r\n"
               "Content-Length: %d\r\nConnection: close\r\n%s\r\n"
               % (status, len(b), extra)).encode())
    try:
        conn.send(b)
    except Exception:
        pass


def _dns_reply(data):
    if len(data) < 12:
        return b""
    i = 12
    while i < len(data) and data[i] != 0:
        i += 1 + data[i]
    qend = i + 5
    if qend > len(data):
        return b""
    qtype = (data[qend - 4] << 8) | data[qend - 3]
    question = data[12:qend]
    if qtype != 1:   # bukan query A -> NODATA, agar resolver pindah ke IPv4
        return data[0:2] + b"\x81\x80" + b"\x00\x01\x00\x00\x00\x00\x00\x00" + question
    return (data[0:2] + b"\x81\x80" + b"\x00\x01\x00\x01\x00\x00\x00\x00"
            + question + b"\xc0\x0c" + b"\x00\x01\x00\x01"
            + b"\x00\x00\x00\x3c" + b"\x00\x04" + IP_BYTES)


def _handle_http(conn, ap_ssid, ip):
    conn.settimeout(3)
    data = b""
    try:
        while b"\r\n\r\n" not in data and len(data) < 4096:
            chunk = conn.recv(512)
            if not chunk:
                break
            data += chunk
        head, _, rest = data.partition(b"\r\n\r\n")
        lines = head.split(b"\r\n")
        if not lines or not lines[0]:
            return
        parts = lines[0].split()
        if len(parts) < 2:
            return
        method = parts[0].decode()
        path = parts[1].decode()
        clen = 0
        for ln in lines[1:]:
            if ln.lower().startswith(b"content-length:"):
                try:
                    clen = int(ln.split(b":")[1].strip())
                except Exception:
                    clen = 0
        while len(rest) < clen:
            chunk = conn.recv(512)
            if not chunk:
                break
            rest += chunk
        body = rest[:clen].decode()

        if method == "POST" and path.startswith("/save"):
            form = _parse_qs(body)
            ssid = str(form.get("wifi_ssid", "")).strip()
            password = str(form.get("wifi_pass", ""))
            if not ssid:
                _resp(conn, "400 Bad Request", ERR_PAGE)
                return
            save_wifi(ssid, password)
            _resp(conn, "200 OK", OK_PAGE)
            print("[portal] WiFi disimpan:", ssid, "— reboot...")
            time.sleep(1)
            machine.reset()
        elif path in ("/generate_204", "/gen_204", "/hotspot-detect.html",
                      "/connecttest.txt", "/ncsi.txt", "/canonical.html", "/success.txt"):
            _resp(conn, "302 Found", "", extra="Location: http://%s/\r\n" % ip)
        else:
            ssid, _ = load_wifi()
            _resp(conn, "200 OK", PAGE.replace("__AP__", _esc(ap_ssid))
                  .replace("__IP__", _esc(ip)).replace("__SSID__", _esc(ssid)))
    except Exception as e:
        print("[portal] http error:", e)
    finally:
        try:
            conn.close()
        except Exception:
            pass


def start_portal():
    """Buka AP + captive portal. Hanya meminta SSID & password WiFi."""
    try:
        network.WLAN(network.STA_IF).active(False)
    except Exception:
        pass
    ap = network.WLAN(network.AP_IF)
    ap.active(True)
    uid = binascii.hexlify(machine.unique_id()).decode()[-4:].upper()
    ap_ssid = AP_PREFIX + uid
    try:
        ap.config(essid=ap_ssid, authmode=0)   # AP terbuka
    except Exception:
        ap.config(essid=ap_ssid)
    ip = ap.ifconfig()[0]

    print("")
    print("=== PORTAL WIFI POLARBEAR ===")
    print("WiFi AP :", ap_ssid, "(terbuka)")
    print("Buka    : http://%s" % ip)
    print("Isi     : SSID + password WiFi saja")
    print("=============================")

    srv = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
    srv.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
    srv.bind(("0.0.0.0", 80))
    srv.listen(2)
    srv.setblocking(False)

    dns = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
    dns.bind(("0.0.0.0", 53))
    dns.setblocking(False)

    led = None
    try:
        led = Pin(2, Pin.OUT)
    except Exception:
        pass

    t0 = time.ticks_ms()
    last_blink = 0
    while True:
        if time.ticks_diff(time.ticks_ms(), t0) > PORTAL_TIMEOUT_MS:
            print("[portal] timeout, reboot.")
            machine.reset()

        now = time.ticks_ms()
        if led and time.ticks_diff(now, last_blink) > 500:
            led.value(1 - led.value())
            last_blink = now

        try:
            r, _, _ = select.select([srv, dns], [], [], 1)
        except Exception:
            time.sleep_ms(200)
            continue

        for s in r:
            if s is dns:
                try:
                    data, addr = dns.recvfrom(512)
                    rep = _dns_reply(data)
                    if rep:
                        dns.sendto(rep, addr)
                except Exception:
                    pass
            else:
                try:
                    conn, _ = srv.accept()
                    _handle_http(conn, ap_ssid, ip)
                except Exception as e:
                    print("[portal] accept:", e)


# ---------- selftest (tanpa WiFi) ----------
def u32(h, l):
    return (h << 16) | l


def s32(h, l):
    v = u32(h, l)
    return v - (1 << 32) if v & 0x80000000 else v


def run_selftest(loops=0):
    print("Selftest Modbus — baud %d, slave kandidat %s" % (BAUD, SLAVE_CANDIDATES))
    if not detect_slave():
        print("GAGAL: tidak ada balasan. Cek A/B, GND, DE/RE, alamat slave, baud.")
        return
    i = 0
    while True:
        try:
            ir = read_retry(4, 0, 45) + read_retry(4, 45, 45)
            hr = read_retry(3, 0, 45)
        except OSError as e:
            print("Baca gagal:", e)
            time.sleep(2)
            continue
        print("pv_v=%.1f pv_w=%.1f out_w=%.1f bat_v=%.2f soc=%d grid_v=%.1f temp=%.1f fault=%d warn=%d bat_w=%.1f" % (
            ir[1] * 0.1, u32(ir[3], ir[4]) * 0.1, u32(ir[9], ir[10]) * 0.1,
            ir[17] * 0.01, ir[18], ir[20] * 0.1, ir[25] * 0.1,
            ir[40], ir[41], s32(ir[77], ir[78]) * 0.1))
        print("holding[1,2,22,34..37] =", hr[1], hr[2], hr[22], hr[34], hr[35], hr[36], hr[37])
        i += 1
        if loops and i >= loops:
            return
        time.sleep(3)


# ---------- siklus gateway ----------
def build_payload(ok, input_raw, holding_raw, err, results):
    p = {
        "ok": ok, "slave": slave_id, "input_raw": input_raw,
        "holding_raw": holding_raw if holding_raw else None,
        "error": err, "interval_sec": max(1, POLL_MS // 1000),
    }
    if results:
        p["cmd_results"] = list(results)
    return p


def main():
    if SELFTEST:
        run_selftest()
        return

    ssid, password = load_wifi()
    if not ssid:
        start_portal()
        return

    wlan = wifi_connect(ssid, password)
    if not wlan.isconnected():
        # WiFi tidak tersambung (mis. password salah) -> buka portal untuk perbaiki.
        print("WiFi tidak tersambung — membuka portal WiFi.")
        start_portal()
        return

    if not DEVICE_TOKEN or DEVICE_TOKEN.startswith("pb_GANTI"):
        print("!! DEVICE_TOKEN belum diisi di kode firmware — berhenti.")
        while True:
            feed()
            time.sleep(1)

    if not detect_slave():
        log("Peringatan: inverter belum menjawab, akan dicoba ulang tiap siklus.")

    holding = None
    pending = []
    n = 0
    force_hr = True
    blocked_until = 0

    while True:
        feed()
        gc.collect()

        if poll_boot_button():
            print("Tombol BOOT ditahan 3 dtk — membuka portal WiFi.")
            start_portal()

        now = time.ticks_ms()

        if blocked_until:
            if time.ticks_diff(blocked_until, now) > 0:
                offline_buffer[:] = []
                time.sleep_ms(1000)
                continue
            blocked_until = 0
            log("Backoff 402 selesai, coba kirim lagi.")

        if not wlan.isconnected():
            wlan = wifi_connect(ssid, password)

        ok = False
        err = None
        input_raw = []
        try:
            input_raw = read_input_all()
            ok = True
            if force_hr or n % HOLDING_EVERY == 0:
                try:
                    holding = read_holding_all()
                    force_hr = False
                except OSError as e:
                    log("Gagal baca holding:", e)
        except OSError as e:
            err = str(e)
            log("Baca inverter gagal:", e)
            detect_slave()
        feed()

        payload = build_payload(ok, input_raw, holding, err, pending)

        if wlan.isconnected():
            while offline_buffer:
                try:
                    st, obj = post(offline_buffer[0])
                except Exception as e:
                    log("Flush buffer gagal:", e)
                    break
                if st == 200:
                    offline_buffer.pop(0)
                    feed()
                elif st == 402:
                    log("402 saat flush — buffer dibuang, backoff 1 jam.")
                    offline_buffer[:] = []
                    blocked_until = time.ticks_add(time.ticks_ms(), 3600_000)
                    break
                else:
                    log("Flush buffer HTTP", st)
                    break

            if not blocked_until:
                try:
                    st, obj = post(payload)
                    if st == 200:
                        pending = []
                        cmds = (obj or {}).get("commands", [])
                        if cmds:
                            log("Perintah dari server:", len(cmds))
                        for c in cmds:
                            pending.append(run_cmd(c))
                            force_hr = True
                        log("Ingest OK  ok=%s soc_raw=%s cmd=%d" % (
                            ok, (input_raw[18] if len(input_raw) > 18 else "-"), len(cmds)))
                    elif st == 402:
                        log("402 — langganan tidak aktif. Buffer dikosongkan, backoff 1 jam.")
                        offline_buffer[:] = []
                        pending = []
                        blocked_until = time.ticks_add(time.ticks_ms(), 3600_000)
                    elif st == 401:
                        log("401 — token salah/revoked. Cek DEVICE_TOKEN di kode.")
                        time.sleep(30)
                    elif st == 429:
                        log("429 — rate limit, jeda sebentar.")
                        time.sleep(5)
                    else:
                        log("HTTP", st, (obj or {}).get("error") if isinstance(obj, dict) else "")
                        enqueue(payload)
                        pending = []   # hasil sudah ikut di payload yang di-buffer
                except Exception as e:
                    log("Kirim gagal:", e)
                    enqueue(payload)
                    pending = []       # hasil sudah ikut di payload yang di-buffer
        else:
            enqueue(payload)
            pending = []               # hasil sudah ikut di payload yang di-buffer

        n += 1
        left = POLL_MS - time.ticks_diff(time.ticks_ms(), now)
        while left > 0:
            if poll_boot_button():
                print("Tombol BOOT ditahan 3 dtk — membuka portal WiFi.")
                start_portal()
            chunk = 200 if left > 200 else left
            time.sleep_ms(chunk)
            left -= chunk


main()
