# PolarBear Gateway — firmware ESP32 (MicroPython) v4 — SATU FILE
#
# v4 (pasangan server Rust + TimescaleDB) — perbaikan temuan P1:
#   - device_ts  : waktu device via NTP (ntptime) dikirim tiap payload →
#                  data buffer offline tidak lagi diberi waktu server (P1-2)
#   - payload_id : ID unik per payload → server mengabaikan duplikat (P1-3)
#   - BUFFER_MAX : buffer offline 50 payload (sebelumnya 10) (P1-14)
#   - HTTP 402   : buffer TIDAK dibuang lagi; dibackoff 1 jam lalu dikirim
#                  ulang saat langganan aktif (P1-13)
#   - interval   : server bisa menyetel interval polling via field
#                  intervalSec pada respons ingest (P1-6); default dinaikkan ke 30 s
#   - min/max    : rentang write diambil dari server (commands[].min/.max)
#                  bila ada, fallback ke WRITE_ALLOWED (P1-15)
#   - READ_MODE  : "auto" — deteksi Growatt (FC04) vs Deye/Sunsynk (FC03)
#                  dari holding[0]; Deye single-phase 0..279, three-phase
#                  0..730, dikirim sebagai input_raw + holding_raw
#
# Alur:
#   1) SERVER_URL dan DEVICE_TOKEN diisi DI SINI (kode), bukan di portal.
#   2) Pertama kali: portal WiFi terbuka -> isi SSID + password saja.
#   3) Setelah tersimpan, device reboot, konek WiFi, sinkron waktu NTP.
#   4) Butuh ganti WiFi saat device sudah jalan: tahan tombol BOOT >= 3 detik.
#
# Wiring (MAX485 / MAX3485):
#   ESP32 GPIO17 (TX) -> DI
#   ESP32 GPIO16 (RX) <- RO
#   ESP32 GPIO4       -> DE + RE (disatukan)
#   GND ESP32         -> GND modul RS485 (wajib)
#   ESP32 GPIO27      -> DATA DHT22 (VCC 3.3V, GND)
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
SERVER_URL = "http://10.10.66.10"        # base URL server PolarBear (API Rust)
DEVICE_TOKEN = "pb_hhS3Fl2Ls5b5FSQ2TwDfk6tc1qKuwJk1"        # token dari Admin -> Onboarding

SLAVE_CANDIDATES = [1, 11]                     # alamat Modbus inverter
POLL_MS = 30000                                # interval kirim default (ms) — v4: 30 s (P1-6)
POLL_MS_MIN = 5000                             # batas interval dari server
POLL_MS_MAX = 3600000
HOLDING_EVERY = 5                              # baca holding tiap N siklus (mode input)

# Mode blok register — "auto" mendeteksi sendiri:
#   Growatt SPF : telemetri FC04 0..89 + setting FC03 0..44
#   Deye/Sunsynk: SEMUA data di FC03; satu blok holding dikirim sebagai
#                 input_raw + holding_raw (indeks absolut, sesuai profil server).
# "auto" memakai probe FC04 (hanya Growatt yang menjawab input register),
# lalu jatuh ke FC03 (Deye) bila FC04 tidak menjawab. Mode hasil deteksi
# disimpan di _mode dan akan diulang otomatis bila pembacaan gagal.
# Paksa "input" / "holding" hanya bila auto-deteksi benar-benar tidak cocok.
READ_MODE = "auto"
_mode = None                                   # hasil deteksi runtime (None = belum)
HOLDING_BLOCK_START = 0
HOLDING_BLOCK_COUNT = 280                      # Deye single-phase: reg 0..279
HOLDING_BLOCK_COUNT_3PH = 731                  # Deye three-phase: reg 0..730

# Blok Growatt (mode input) — ubah bila model memakai peta berbeda.
INPUT_BLOCK_START = 0
INPUT_BLOCK_COUNT = 90                         # telemetri FC04
INPUT_HOLDING_COUNT = 45                       # setting FC03
BUFFER_MAX = 50                                # v4: buffer offline lebih besar (P1-14)
NTP_SERVER = "pool.ntp.org"                    # v4: sinkron waktu (P1-2)
NTP_RETRY_S = 600                              # coba ulang NTP tiap 10 menit jika belum sinkron
NTP_REFRESH_S = 6 * 3600                       # refresh NTP tiap 6 jam
BAUD = 9600
UART_TX = 17
UART_RX = 16
DE_RE_PIN = 4                                  # None bila modul auto-direction
DHT22_PIN = 27                                 # GPIO sensor suhu ruangan DHT22 (None = nonaktif)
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

_payload_seq = 0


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

# ---------- DHT22 (suhu ruangan, GPIO27) ----------
try:
    import dht
    _dht22 = dht.DHT22(Pin(DHT22_PIN)) if DHT22_PIN is not None else None
except Exception:
    _dht22 = None

_last_dht_ms = 0
_last_room_temp = None


def read_room_temp():
    """Baca suhu ruangan DHT22 (C); minimal jeda 2 dtk, None bila gagal."""
    global _last_dht_ms, _last_room_temp
    if _dht22 is None:
        return None
    now = time.ticks_ms()
    if _last_room_temp is not None and time.ticks_diff(now, _last_dht_ms) < 2000:
        return _last_room_temp
    try:
        _dht22.measure()
        t = round(float(_dht22.temperature()), 1)
        _last_dht_ms = now
        if -40.0 <= t <= 100.0:
            _last_room_temp = t
            return t
    except Exception as e:
        _last_dht_ms = now
        log("DHT22 baca gagal:", e)
    return None

slave_id = SLAVE_CANDIDATES[0]
_last_cmd = time.ticks_ms()

# Register holding yang boleh ditulis — FALLBACK saja.
# v4 (P1-15): rentang sesungguhnya dikirim server via commands[].min/.max.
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


def read_block(fc, start, count):
    """Baca `count` register mulai `start`, dipecah per 45 agar aman."""
    out = []
    off = 0
    while off < count:
        n = min(45, count - off)
        out += read_retry(fc, start + off, n)
        off += n
    return out


def read_input_all():
    """Telemetri. Mode input: FC04. Mode holding: blok FC03 (Deye)."""
    m = current_mode()
    if m is None:
        raise OSError("mode register belum terdeteksi")
    if m == "holding":
        # Deye: telemetri ada di holding; blok ini juga dipakai sebagai holding_raw.
        return read_block(3, HOLDING_BLOCK_START, HOLDING_BLOCK_COUNT)
    first = min(45, INPUT_BLOCK_COUNT)
    out = read_retry(4, INPUT_BLOCK_START, first)
    off = first
    while off < INPUT_BLOCK_COUNT:
        n = min(45, INPUT_BLOCK_COUNT - off)
        try:
            out += read_retry(4, INPUT_BLOCK_START + off, n)
        except OSError:
            out += [0] * n
            break
        off += n
    return out


def read_holding_all():
    """Register holding untuk read-back setting."""
    m = current_mode()
    if m is None:
        raise OSError("mode register belum terdeteksi")
    if m == "holding":
        return read_block(3, HOLDING_BLOCK_START, HOLDING_BLOCK_COUNT)
    return read_retry(3, 0, INPUT_HOLDING_COUNT)


def detect_slave():
    global slave_id
    # FC03 berlaku untuk Growatt (setting) maupun Deye (semua data).
    # FC04 dicoba sebagai fallback untuk gateway Growatt lama.
    for sid in SLAVE_CANDIDATES:
        slave_id = sid
        for fc in (3, 4):
            try:
                read_regs(fc, 0, 1)
                log("Inverter menjawab di alamat", sid, "FC", fc)
                return True
            except OSError as e:
                log("Alamat", sid, "FC", fc, "gagal:", e)
        feed()
    slave_id = SLAVE_CANDIDATES[0]
    return False


def _probe(fc, addr, count, tries=3):
    """Baca register dengan retry; None bila semua percobaan gagal."""
    last = None
    for i in range(tries):
        try:
            return read_regs(fc, addr, count)
        except OSError as e:
            last = e
            feed()
            if i + 1 < tries:
                time.sleep_ms(120)
    log("Probe FC%d @%d gagal: %s" % (fc, addr, last))
    return None


def _looks_like_growatt(regs):
    """Validasi kasar isi FC04 supaya exception/zeros Deye tidak dianggap Growatt."""
    if not regs or all(v == 0 or v == 0xFFFF for v in regs):
        return False
    if len(regs) > 1 and regs[1] > 7000:     # reg 1: tegangan PV x0.1 (<=700 V)
        return False
    if len(regs) > 18 and regs[18] > 100:    # reg 18: SOC (%)
        return False
    return True


def _holding_fingerprint_ok():
    """Cek apakah holding 150/183/184 berisi telemetri khas Deye/Sunsynk."""
    fp = _probe(3, 150, 35, tries=2)   # 150..184
    if not fp:
        return False
    grid_v = fp[0]                     # 150: tegangan grid (0.1 V)
    bat_v = fp[33]                     # 183: tegangan baterai (0.01 V)
    soc = fp[34]                       # 184: SOC (%)
    return (1500 <= grid_v <= 2800 and 3000 <= bat_v <= 6500 and soc <= 100)


def detect_read_mode(force=False):
    """Tentukan layout register: Growatt (FC04) atau Deye/Sunsynk (FC03).

    Urutan (paling andal dulu):
      1. Probe FC04. Hanya Growatt SPF yang punya telemetri input register;
         Deye menjawab exception/timeout untuk FC04. Bila menjawab -> input.
      2. Bila FC04 tidak menjawab, inverter dianggap Deye -> FC03.
         holding[0] menentukan blok single-phase vs three-phase.
      3. Fingerprint holding 150/183/184 dipakai sebagai konfirmasi/log.

    Hasil disimpan di `_mode` (bukan menimpa READ_MODE) supaya bisa
    dideteksi ulang otomatis saat pembacaan gagal.
    """
    global _mode, HOLDING_BLOCK_COUNT
    if READ_MODE in ("input", "holding"):
        _mode = READ_MODE
        return _mode
    if _mode is not None and not force:
        return _mode

    prev = _mode

    # Saat deteksi ulang: pertahankan mode yang sudah terbukti bekerja bila
    # register-nya masih menjawab. Ini mencegah Deye yang sempat timeout
    # berpindah salah ke mode input.
    if prev == "holding":
        dt = _probe(3, 0, 1, tries=2)
        if dt is not None:
            val = dt[0]
            if (val & 0xFF00) in (0x0500, 0x0600):
                HOLDING_BLOCK_COUNT = HOLDING_BLOCK_COUNT_3PH
            else:
                HOLDING_BLOCK_COUNT = 280
            _mode = "holding"
            log("Mode holding dipertahankan (FC03 masih menjawab)")
            return _mode
    elif prev == "input":
        ir = _probe(4, INPUT_BLOCK_START, min(20, INPUT_BLOCK_COUNT), tries=2)
        if ir is not None and _looks_like_growatt(ir):
            _mode = "input"
            log("Mode input dipertahankan (FC04 masih valid)")
            return _mode

    # 1. FC04 = pembeda paling andal (hanya Growatt).
    ir = _probe(4, INPUT_BLOCK_START, min(20, INPUT_BLOCK_COUNT), tries=3)
    if ir is not None and _looks_like_growatt(ir):
        _mode = "input"
        log("Growatt/input terdeteksi (FC04 valid) — mode input")
        return _mode
    if ir is not None:
        log("FC04 menjawab tapi isinya tidak mirip Growatt — lanjut cek holding")

    # 2. FC04 tidak ada -> kandidat Deye/holding. Pastikan FC03 terbaca.
    dt = _probe(3, 0, 1, tries=3)
    if dt is None:
        _mode = None
        log("Auto-deteksi: FC03 & FC04 tidak menjawab, coba lagi nanti")
        return _mode

    val = dt[0]
    top = val & 0xFF00
    deye_type = top in (0x0100, 0x0300, 0x0500, 0x0600)
    fp_ok = _holding_fingerprint_ok() if not deye_type else False

    if deye_type or fp_ok:
        if top in (0x0500, 0x0600):
            HOLDING_BLOCK_COUNT = HOLDING_BLOCK_COUNT_3PH
            kind = "Deye three-phase"
        else:
            HOLDING_BLOCK_COUNT = 280
            kind = "Deye single-phase"
        _mode = "holding"
        reason = "device type" if deye_type else "fingerprint"
        log("%s terdeteksi (%s, holding[0]=0x%04X) — mode holding 0..%d" %
            (kind, reason, val, HOLDING_BLOCK_COUNT - 1))
        return _mode

    # Ambigu (mis. Growatt holding[0]=0-2) tapi FC04 belum menjawab.
    # Jangan kunci ke input/holding; coba lagi siklus berikutnya.
    _mode = None
    log("FC03 menjawab (holding[0]=%d/0x%04X) tapi bukan profil Deye & FC04 belum valid; coba lagi" % (val, val))
    return _mode


def current_mode():
    """Mode aktif: paksa dari config, atau hasil auto-deteksi."""
    global _mode
    if READ_MODE in ("input", "holding"):
        return READ_MODE
    if _mode is None:
        detect_read_mode()
    return _mode  # None = belum terdeteksi"


# ---------- waktu NTP (v4, P1-2) ----------
_time_synced = False
_last_ntp = 0


def sync_time(force=False):
    """Set RTC via NTP. device_ts hanya dikirim bila waktu valid."""
    global _time_synced, _last_ntp
    now = time.ticks_ms()
    if not force and _time_synced:
        if time.ticks_diff(now, _last_ntp) < NTP_REFRESH_S * 1000:
            return True
    try:
        import ntptime
        ntptime.host = NTP_SERVER
        ntptime.settime()
        _time_synced = True
        _last_ntp = now
        log("NTP OK:", time.localtime())
        return True
    except Exception as e:
        log("NTP gagal (akan dicoba ulang):", e)
        _last_ntp = now
        return False


def _epoch_from_utc(tm):
    """Konversi time.gmtime() -> epoch Unix.

    Tidak memakai time.time() langsung karena sebagian build MicroPython
    memakai epoch 2000-01-01 (bukan 1970), sehingga sanity check Unix gagal
    dan device_ts tidak pernah terkirim.
    """
    y, mo, d = tm[0], tm[1], tm[2]
    hh, mm, ss = tm[3], tm[4], tm[5]
    y2 = y - (1 if mo <= 2 else 0)
    era = (y2 if y2 >= 0 else y2 - 399) // 400
    yoe = y2 - era * 400
    doy = (153 * (mo + (-3 if mo > 2 else 9)) + 2) // 5 + d - 1
    doe = yoe * 365 + yoe // 4 - yoe // 100 + doy
    days = era * 146097 + doe - 719468        # hari sejak 1970-01-01
    return days * 86400 + hh * 3600 + mm * 60 + ss


def device_ts():
    """Epoch detik UTC bila waktu sudah sinkron; None bila belum."""
    if not _time_synced:
        return None
    try:
        tm = time.gmtime()
        if tm[0] >= 2020:                     # sanity: RTC valid
            return _epoch_from_utc(tm)
    except Exception:
        pass
    return None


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
    """Buffer offline — v4: BUFFER_MAX payload, yang tertua dibuang dulu (ring)."""
    if len(offline_buffer) >= BUFFER_MAX:
        offline_buffer.pop(0)
    offline_buffer.append(payload)
    gc.collect()


# ---------- eksekusi perintah tulis ----------
def run_cmd(c):
    res = {"id": c.get("id"), "ok": False, "readback": None, "error": None}
    try:
        reg = int(c["reg"])
        val = int(c["value"])
        # v4 (P1-15): min/max dari server menang; WRITE_ALLOWED hanya fallback
        if c.get("min") is not None and c.get("max") is not None:
            lo, hi = int(c["min"]), int(c["max"])
        else:
            lo, hi = WRITE_ALLOWED.get(reg, (0, 65535))
        if reg not in WRITE_ALLOWED and c.get("min") is None:
            raise ValueError("register %d tidak diizinkan" % reg)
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


def s16(v):
    return v - 0x10000 if v & 0x8000 else v


def s32(h, l):
    v = u32(h, l)
    return v - (1 << 32) if v & 0x80000000 else v


def run_selftest(loops=0):
    print("Selftest Modbus — baud %d, slave kandidat %s" % (BAUD, SLAVE_CANDIDATES))
    if not detect_slave():
        print("GAGAL: tidak ada balasan. Cek A/B, GND, DE/RE, alamat slave, baud.")
        return
    detect_read_mode()
    m = current_mode()
    print("Mode register:", m or "unknown", "| blok:", HOLDING_BLOCK_COUNT if m == "holding" else INPUT_BLOCK_COUNT)
    i = 0
    while True:
        try:
            if m is None:
                raise OSError("mode belum terdeteksi")
            if m == "holding":
                ir = read_block(3, HOLDING_BLOCK_START, HOLDING_BLOCK_COUNT)
                hr = ir
            else:
                ir = read_input_all()
                hr = read_holding_all()
        except OSError as e:
            print("Baca gagal:", e)
            detect_read_mode(force=True)
            m = current_mode()
            time.sleep(2)
            continue
        m = current_mode()
        if m == "holding":
            print("deye: pv=%dW load=%dW bat=%dW soc=%d%% grid=%.1fV temp=%.1fC" % (
                ir[186] + ir[187], s16(ir[178]), s16(ir[190]), ir[184],
                ir[150] * 0.1, ir[91] * 0.1 - 100))
        elif m == "input":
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
_boot_tag = None


def _payload_tag():
    """Penanda unik per boot agar payload_id tidak bentrok setelah reboot."""
    global _boot_tag
    if _boot_tag is None:
        ts = device_ts()
        if ts:
            _boot_tag = str(ts)
        else:
            try:
                _boot_tag = binascii.hexlify(os.urandom(3)).decode()
            except Exception:
                _boot_tag = str(time.ticks_ms())
    return _boot_tag


def poll_wait(ms):
    """Tunggu sambil tetap melayani tombol BOOT (portal WiFi)."""
    left = ms
    while left > 0:
        if poll_boot_button():
            print("Tombol BOOT ditahan 3 dtk — membuka portal WiFi.")
            start_portal()
        chunk = 200 if left > 200 else left
        time.sleep_ms(chunk)
        left -= chunk


def build_payload(ok, input_raw, holding_raw, err, results):
    global _payload_seq
    _payload_seq = (_payload_seq + 1) % 0xFFFF
    uid = binascii.hexlify(machine.unique_id()).decode()[-6:]
    p = {
        "ok": ok, "slave": slave_id, "input_raw": input_raw,
        "holding_raw": holding_raw if holding_raw else None,
        "error": err, "interval_sec": max(1, POLL_MS // 1000),
        "payload_id": "%s-%s-%06d" % (uid, _payload_tag(), _payload_seq),   # v4 (P1-3)
    }
    ts = device_ts()                                     # v4 (P1-2)
    if ts is not None:
        p["device_ts"] = ts
    rt = read_room_temp()
    if rt is not None:
        p["room_temp"] = rt
    if results:
        p["cmd_results"] = list(results)
    return p


def main():
    global POLL_MS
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

    sync_time(force=True)   # v4: waktu NTP sebelum ingest pertama

    if not detect_slave():
        log("Peringatan: inverter belum menjawab, akan dicoba ulang tiap siklus.")
    detect_read_mode()

    holding = None
    pending = []
    n = 0
    force_hr = True
    mode_fail = 0                # gagal baca berturut-turut -> deteksi ulang mode
    blocked_until = 0
    block_sample_ms = 30000   # v4: selama backoff 402 tetap sampling tiap 30 dtk
    last_block_sample = 0

    while True:
        feed()
        gc.collect()

        if poll_boot_button():
            print("Tombol BOOT ditahan 3 dtk — membuka portal WiFi.")
            start_portal()

        # v4: refresh NTP periodik (tanpa mengganggu siklus utama)
        sync_time()

        now = time.ticks_ms()

        if blocked_until:
            # ---- v4 (P1-13): backoff 402 — buffer DIPERTAHANKAN, sampling pelan ----
            if time.ticks_diff(blocked_until, now) > 0:
                if time.ticks_diff(now, last_block_sample) >= block_sample_ms:
                    last_block_sample = now
                    try:
                        input_raw = read_input_all()
                        enqueue(build_payload(True, input_raw, None, None, []))
                        log("[402] sampel di-buffer (%d/%d)" % (len(offline_buffer), BUFFER_MAX))
                    except OSError as e:
                        log("[402] baca inverter gagal:", e)
                # coba kirim ulang lebih awal tiap 5 menit (langganan mungkin sudah diperpanjang)
                if time.ticks_diff(now, blocked_until) < -5 * 60000 and offline_buffer:
                    blocked_until = now   # hentikan backoff, coba flush
                time.sleep_ms(1000)
                continue
            blocked_until = 0
            log("Backoff 402 selesai, flush buffer:", len(offline_buffer))

        if not wlan.isconnected():
            wlan = wifi_connect(ssid, password)

        if READ_MODE == "auto":
            detect_read_mode()

        ok = False
        err = None
        input_raw = []
        try:
            input_raw = read_input_all()
            ok = True
            mode_fail = 0
            if current_mode() == "holding":
                # Satu blok FC03 dipakai untuk telemetri dan read-back setting.
                holding = input_raw
            elif force_hr or n % HOLDING_EVERY == 0:
                try:
                    holding = read_holding_all()
                    force_hr = False
                except OSError as e:
                    log("Gagal baca holding:", e)
        except OSError as e:
            err = str(e)
            mode_fail += 1
            log("Baca inverter gagal (%d/2):" % mode_fail, e)
            if mode_fail >= 2:
                mode_fail = 0
                if READ_MODE == "auto":
                    log("Deteksi ulang mode register...")
                    detect_slave()
                    detect_read_mode(force=True)
                else:
                    detect_slave()
        feed()

        if not ok:
            # Jangan kirim reading nol saat inverter gagal dibaca — nilai dashboard
            # akan tetap memakai reading terakhir yang valid.
            log("Lewati ingest: data inverter tidak tersedia")
            n += 1
            poll_wait(POLL_MS)
            continue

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
                    # v4 (P1-13): buffer TIDAK dibuang — tunggu langganan aktif lagi
                    log("402 saat flush — buffer dipertahankan (%d), backoff 1 jam." % len(offline_buffer))
                    blocked_until = time.ticks_add(time.ticks_ms(), 3600_000)
                    last_block_sample = time.ticks_ms()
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
                        # v4 (P1-6): server bisa menyetel interval polling
                        try:
                            new_iv = int((obj or {}).get("intervalSec") or 0)
                            if new_iv:
                                new_ms = min(POLL_MS_MAX, max(POLL_MS_MIN, new_iv * 1000))
                                if new_ms != POLL_MS:
                                    log("Interval polling diubah server: %d -> %d ms" % (POLL_MS, new_ms))
                                    POLL_MS = new_ms
                        except Exception:
                            pass
                        soc_raw = "-"
                        if current_mode() == "holding" and len(input_raw) > 184:
                            soc_raw = input_raw[184]
                        elif len(input_raw) > 18:
                            soc_raw = input_raw[18]
                        log("Ingest OK  ok=%s soc_raw=%s room_temp=%s cmd=%d buf=%d" % (
                            ok, soc_raw, payload.get("room_temp", "-"), len(cmds), len(offline_buffer)))
                    elif st == 402:
                        # v4 (P1-13): buffer DIPERTAHANKAN, backoff 1 jam, sampling pelan
                        log("402 — langganan tidak aktif. Buffer dipertahankan (%d), backoff 1 jam." % (len(offline_buffer) + 1))
                        enqueue(payload)
                        pending = []
                        blocked_until = time.ticks_add(time.ticks_ms(), 3600_000)
                        last_block_sample = time.ticks_ms()
                    elif st == 401:
                        log("401 — token salah/revoked. Cek DEVICE_TOKEN di kode.")
                        enqueue(payload)
                        pending = []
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
        if left < 0:
            left = 0
        poll_wait(left)


main()

