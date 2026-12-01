# ESP32 (MicroPython) v2.0 - Generic Multi-Brand Modbus Reader
import network, time, json, machine, gc
from machine import UART, Pin

try:
    import urequests as requests
except ImportError:
    import requests

# ================== ISI BAGIAN INI ==================
WIFI_SSID = "NAMA_WIFI_ANDA"
WIFI_PASS = "PASSWORD_WIFI_ANDA"
SERVER_URL = "http://10.10.66.10:8000/api/ingest"
API_KEY = "TEMPEL_HEADER_TOKEN_DARI_ADMIN_PANEL"
DEVICE_ID = "esp32_rumah_1"
SLAVE_CANDIDATES = [1, 11]
POLL_MS = 10000
FW_VERSION = "2.0.0"
# =====================================================

BAUD = 9600
MIN_GAP_MS = 900
HOLDING_EVERY = 5
HTTP_TIMEOUT = 5

# Default awal sebelum server mengirim konfigurasi poll sesuai model inverter
poll_cfg = {
    "input_fc": 4,
    "input_ranges": [[0, 45], [45, 45]],
    "holding_fc": 3,
    "holding_ranges": [[0, 45]],
}

uart = UART(2, baudrate=BAUD, tx=17, rx=16, bits=8, parity=None, stop=1)
de_re = Pin(4, Pin.OUT, value=0)
slave_id = SLAVE_CANDIDATES[0]
_last_cmd = time.ticks_ms()
wdt = machine.WDT(timeout=60000)
offline_buffer = []


class DropSkipError(Exception):
    pass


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
    de_re.value(1)
    uart.write(frame)
    try:
        uart.flush()
    except AttributeError:
        time.sleep_ms(len(frame) * 2 + 5)
    time.sleep_ms(2)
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
        raise OSError("timeout")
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


def read_ranges(fc, ranges):
    out = {}
    for start, count in ranges:
        vals = read_retry(fc, start, count)
        for i, v in enumerate(vals):
            out[str(start + i)] = v
        wdt.feed()
    return out


def wifi_connect():
    wlan = network.WLAN(network.STA_IF)
    wlan.active(True)
    if not wlan.isconnected():
        print("Konek WiFi...")
        wlan.connect(WIFI_SSID, WIFI_PASS)
        t0 = time.ticks_ms()
        while not wlan.isconnected():
            if time.ticks_diff(time.ticks_ms(), t0) > 15000:
                print("WiFi gagal tersambung.")
                return wlan
            time.sleep_ms(500)
            wdt.feed()
    print("WiFi OK:", wlan.ifconfig())
    return wlan


def detect_slave():
    global slave_id
    fc = poll_cfg.get("input_fc", 4)
    ranges = poll_cfg.get("input_ranges", [[0, 1]])
    probe_addr = ranges[0][0] if ranges else 0
    for sid in SLAVE_CANDIDATES:
        slave_id = sid
        try:
            read_regs(fc, probe_addr, 1)
            print("Inverter menjawab di alamat", sid)
            return True
        except OSError as e:
            print("Alamat", sid, "gagal:", e)
        wdt.feed()
    slave_id = SLAVE_CANDIDATES[0]
    return False


def post(payload):
    headers = {"Content-Type": "application/json", "X-API-Key": API_KEY}
    body = json.dumps(payload)
    try:
        r = requests.post(SERVER_URL, data=body, headers=headers, timeout=HTTP_TIMEOUT)
    except TypeError:
        r = requests.post(SERVER_URL, data=body, headers=headers)
    try:
        if r.status_code in (403, 429):
            raise DropSkipError("HTTP %d (di-drop server)" % r.status_code)
        if r.status_code != 200:
            raise Exception("HTTP %d" % r.status_code)
        return r.json()
    finally:
        r.close()


def run_cmd(c):
    res = {"id": c.get("id"), "reg": c.get("reg"), "value": c.get("value"), "ok": False, "readback": None, "error": None}
    try:
        reg, val = int(c["reg"]), int(c["value"])
        write_reg(reg, val)
        wdt.feed()
        time.sleep_ms(1000)

        hfc = poll_cfg.get("holding_fc", 3)
        success = False
        rb = None
        for attempt in range(3):
            wdt.feed()
            rb = read_retry(hfc, reg, 1)[0]
            res["readback"] = rb
            if rb == val:
                success = True
                break
            print("  Readback mismatch (Coba %d/3): minta %d, dapat %d" % (attempt + 1, val, rb))
            time.sleep_ms(500)

        res["ok"] = success
        if not success:
            res["error"] = "inverter tidak menerima setelah 3x coba (nilai kembali %s)" % rb
    except Exception as e:
        res["error"] = str(e)
    print("Perintah:", res)
    return res


def main():
    global poll_cfg, POLL_MS
    wlan = wifi_connect()
    found = detect_slave()
    results = []
    n = 0
    force_hr = True

    while True:
        wdt.feed()
        gc.collect()
        if not wlan.isconnected():
            print("WiFi terputus! Mencoba menyambung ulang...")
            wlan = wifi_connect()
            if not wlan.isconnected():
                time.sleep(5)
                continue

        t0 = time.ticks_ms()
        payload = {"device": DEVICE_ID, "slave": slave_id, "ok": False}
        try:
            payload["raw_input"] = read_ranges(poll_cfg.get("input_fc", 4), poll_cfg.get("input_ranges", [[0, 45]]))
            payload["ok"] = True
        except OSError as e:
            payload["error"] = str(e)
            if not found:
                found = detect_slave()
        print("Baca inverter:", payload["ok"], payload.get("error"))
        wdt.feed()

        if payload["ok"] and (force_hr or n % HOLDING_EVERY == 0):
            try:
                payload["raw_holding"] = read_ranges(poll_cfg.get("holding_fc", 3), poll_cfg.get("holding_ranges", [[0, 45]]))
                force_hr = False
            except OSError as e:
                print("Gagal baca holding:", e)

        payload["results"] = results

        try:
            resp = post(payload)
            if "poll" in resp and resp["poll"]:
                poll_cfg = resp["poll"]
            if "poll_ms" in resp and resp["poll_ms"]:
                POLL_MS = int(resp["poll_ms"])
            results = []
            while offline_buffer:
                old_payload = offline_buffer.pop(0)
                try:
                    post(old_payload)
                except DropSkipError:
                    break
                except Exception:
                    offline_buffer.insert(0, old_payload)
                    break
                wdt.feed()

            for c in resp.get("commands", []):
                results.append(run_cmd(c))
                force_hr = True
        except DropSkipError as e:
            print("Lewati (tidak masuk offline buffer):", e)
            results = []
        except Exception as e:
            print("Gagal kirim ke server:", e)
            if len(offline_buffer) < 10:
                offline_buffer.append(payload)

        n += 1
        if n % 360 == 0:
            check_ota()
        left = POLL_MS - time.ticks_diff(time.ticks_ms(), t0)
        if left > 0:
            time.sleep_ms(left)


def check_ota():
    try:
        import uhashlib, ubinascii
    except ImportError:
        return
    base = SERVER_URL.rsplit("/api/ingest", 1)[0]
    try:
        r = requests.get(base + "/api/ota/latest", timeout=HTTP_TIMEOUT)
        if r.status_code != 200:
            r.close()
            return
        meta = r.json()
        r.close()
        if meta.get("version") == FW_VERSION or not meta.get("sha256"):
            return
        fw_url = base + meta.get("url", "/api/ota/firmware/main.py")
        fr = requests.get(fw_url, timeout=15)
        if fr.status_code != 200:
            fr.close()
            return
        raw = fr.content
        fr.close()
        digest = ubinascii.hexlify(uhashlib.sha256(raw).digest()).decode()
        if digest != meta["sha256"]:
            print("OTA SHA256 mismatch, abort")
            return
        with open("main.py.tmp", "wb") as f:
            f.write(raw)
        import os
        os.rename("main.py.tmp", "main.py")
        print("OTA updated to", meta["version"], "- rebooting")
        machine.reset()
    except Exception as e:
        print("OTA check skip:", e)


main()
