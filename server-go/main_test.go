package main

import (
	"math"
	"net/http"
	"testing"
	"time"
)

func TestUtilMathAndFormatting(t *testing.T) {
	if jsRound(2.5) != 3 || jsRound(-1.5) != -1 {
		t.Fatalf("jsRound unexpected: %v %v", jsRound(2.5), jsRound(-1.5))
	}
	if round2(1.235) != 1.24 {
		t.Fatalf("round2(1.235) = %v, want 1.24", round2(1.235))
	}
	if fin(math.NaN()) != 0 || fin(math.Inf(1)) != 0 || fin(42.5) != 42.5 {
		t.Fatalf("fin unexpected")
	}
	if clamp[int64](150, 0, 100) != 100 || clamp[int64](-5, 0, 100) != 0 || clamp[int64](50, 0, 100) != 50 {
		t.Fatalf("clamp int64 unexpected")
	}
	if fmtF64(230.0) != "230" || fmtF64(0.5) != "0.5" || fmtF64(math.NaN()) != "NaN" {
		t.Fatalf("fmtF64 unexpected")
	}
	if fmtF64Float(85.0) != "85.0" || fmtF64Float(12.34) != "12.34" {
		t.Fatalf("fmtF64Float unexpected")
	}
	if fmtKwh(12.34) != "12,3" {
		t.Fatalf("fmtKwh = %q", fmtKwh(12.34))
	}
	if ptrVal[string](nil) != nil || ptrVal(strPtr("ok")) != "ok" {
		t.Fatalf("ptrVal unexpected")
	}
}

func TestUtilDatesAndMonths(t *testing.T) {
	ts := time.Date(2026, 3, 1, 18, 30, 0, 0, time.UTC) // 2026-03-02 01:30 WIB
	if got := jakartaDayString(ts); got != "2026-03-02" {
		t.Fatalf("jakartaDayString = %q, want 2026-03-02", got)
	}
	if got := currentJakartaMonth(ts); got != "2026-03" {
		t.Fatalf("currentJakartaMonth = %q, want 2026-03", got)
	}
	start, end := monthBounds("2026-12")
	if start.Format("2006-01-02") != "2026-12-01" || end.Format("2006-01-02") != "2027-01-01" {
		t.Fatalf("monthBounds(2026-12) = %v..%v", start, end)
	}
	if prev := prevMonthStr("2026-01"); prev != "2025-12" {
		t.Fatalf("prevMonthStr(2026-01) = %q", prev)
	}
}

func TestContractDecodeAndDerive(t *testing.T) {
	tU16 := "u16"
	tS16 := "s16"
	tU32 := "u32"
	tS32r := "s32r"
	s01 := 0.1
	oNeg := -100.0
	spec := &DecoderSpec{
		Input: []DecoderMapEntry{
			{I: 0, K: "pv1_w", T: &tU16},
			{I: 1, K: "bat_w", T: &tS16},
			{I: 2, K: "out_w", T: &tU32, S: &s01},
			{I: 4, K: "inv_temp", T: &tS32r, S: &s01, O: &oNeg},
			{I: 6, K: "soc", T: &tU16},
		},
		Holding: []DecoderMapEntry{
			{I: 0, K: "out_prio"},
		},
	}
	rawIn := []int64{1500, 0xFF9C, 0, 10000, 1280, 0, 88} // -100 s16, 1000.0W u32, 28.0C s32r
	rawHold := []int64{2}
	dec := decodeRegisters(spec, rawIn, rawHold)
	if dec.Fields["pv1_w"] != 1500 || dec.Fields["bat_w"] != -100 || dec.Fields["out_w"] != 1000 || dec.Fields["inv_temp"] != 28 {
		t.Fatalf("unexpected decoded fields: %+v", dec.Fields)
	}
	if dec.Holding["out_prio"] != 2 {
		t.Fatalf("unexpected holding: %+v", dec.Holding)
	}
	der := deriveReading(dec.Fields)
	if der.PvW != 1500 || der.LoadW != 1000 || der.BattW != -100 || der.Soc != 88 || der.TempC != 28 {
		t.Fatalf("unexpected derived: %+v", der)
	}
	// Temp out-of-range fallback -> 28.0
	badTemp := deriveReading(map[string]float64{"inv_temp": -100, "soc": 150})
	if badTemp.TempC != 28.0 || badTemp.Soc != 100.0 {
		t.Fatalf("sanity fallback failed: %+v", badTemp)
	}
}

func TestCryptoRoundtrip(t *testing.T) {
	secret := "0123456789abcdef0123456789abcdef"
	tok := genDeviceToken()
	if len(tok) < 20 || tok[:3] != "pb_" {
		t.Fatalf("unexpected token: %q", tok)
	}
	enc := encryptToken(secret, tok)
	dec := decryptToken(secret, enc)
	if dec != tok {
		t.Fatalf("encrypt/decrypt mismatch: dec=%q", dec)
	}
	hash := hashPassword("rahasia123")
	if !verifyPassword("rahasia123", hash) || verifyPassword("salah", hash) {
		t.Fatalf("verifyPassword failed")
	}
}

func TestWeatherAndWebhookHelpers(t *testing.T) {
	if c, ok := wmoCondition(0); !ok || c != "clear" {
		t.Fatalf("wmoCondition(0) = %q %v", c, ok)
	}
	if c, ok := wmoCondition(63); !ok || c != "rain" {
		t.Fatalf("wmoCondition(63) = %q %v", c, ok)
	}
	if bmkgCondition(61, "") != "rain" || bmkgCondition(999, "Cerah Berawan") != "partly" {
		t.Fatalf("bmkgCondition unexpected")
	}
	if !wxInIndonesia(-6.91, 107.61) || wxInIndonesia(35.6, 139.7) {
		t.Fatalf("wxInIndonesia unexpected")
	}
	if code, ok := wxNearestAdm4(-6.9175, 107.6191); !ok || code == "" {
		t.Fatalf("wxNearestAdm4 failed: ok=%v code=%q", ok, code)
	}

	ctx := &ApiKeyCtx{UserID: "u1", DeviceIDs: []string{"d1"}}
	u1 := "u1"
	if !ctx.allowsDevice(&u1, "d1") || ctx.allowsDevice(&u1, "d2") {
		t.Fatalf("allowsDevice unexpected")
	}
	if sig := hmacSHA256Hex([]byte("key"), []byte("msg")); len(sig) != 64 {
		t.Fatalf("hmacSHA256Hex len=%d", len(sig))
	}

	cfg := ingAlertCfgFromObj(parseObjText(`{"low_soc_pct":15,"high_temp_c":55,"overload_w":4500}`))
	if cfg.LowSoc != 15 || cfg.HighTemp != 55 || cfg.OverloadW == nil || *cfg.OverloadW != 4500 {
		t.Fatalf("ingAlertCfgFromObj unexpected: %+v", cfg)
	}
	_ = http.StatusOK
}

func TestExtractRoomTemp(t *testing.T) {
	if v := extractRoomTemp(Obj{"room_temp": 29.34}); v == nil || *v != 29.3 {
		t.Fatalf("room_temp expected 29.3, got %v", v)
	}
	if v := extractRoomTemp(Obj{"dht22": Obj{"temp": 27.5}}); v == nil || *v != 27.5 {
		t.Fatalf("nested dht22.temp expected 27.5, got %v", v)
	}
	if v := extractRoomTemp(Obj{"room_temp": 150.0}); v != nil {
		t.Fatalf("out-of-range room_temp expected nil, got %v", *v)
	}
	if v := extractRoomTemp(Obj{}); v != nil {
		t.Fatalf("missing room_temp expected nil, got %v", *v)
	}
}

func TestDeviceOnlineSyncWithClockSkew(t *testing.T) {
	now := time.Date(2026, 12, 17, 7, 3, 0, 0, time.UTC)

	// ESP32 NTP 30 detik lebih cepat dari server -> tetap online & last_seen_at di-clamp ke now
	seen, ok := ingestFreshSeenAt(now.Add(30*time.Second), now)
	if !ok || !seen.Equal(now) {
		t.Fatalf("clock skew +30s expected ok=true & clamped seen=%v, got ok=%v seen=%v", now, ok, seen)
	}
	// Reading > 5 menit di masa depan atau >= 15 menit lalu -> tidak dianggap segar
	if _, ok := ingestFreshSeenAt(now.Add(6*time.Minute), now); ok {
		t.Fatalf("+6m skew should be rejected")
	}
	if _, ok := ingestFreshSeenAt(now.Add(-16*time.Minute), now); ok {
		t.Fatalf("-16m reading should be stale")
	}

	// dashboard & devices memakai helper deviceLiveStatus yang sama
	st, ls := deviceLiveStatus(&devLatest{ts: now.Add(30 * time.Second)}, nil, now)
	if st != "online" || ls == nil {
		t.Fatalf("deviceLiveStatus(+30s) = %q %v, want online", st, ls)
	}
	st2, _ := deviceLiveStatus(&devLatest{ts: now.Add(-20 * time.Minute)}, nil, now)
	if st2 != "offline" {
		t.Fatalf("deviceLiveStatus(-20m) = %q, want offline", st2)
	}
}
