// POST /api/ingest — jantung sistem. Port 1:1 dari ingest.rs.
//
//	P0-1 : presisi penuh — tidak ada pembulatan di jalur simpan (hanya saat tampil)
//	P0-6 : holding_raw di-decode → DeviceSettings.values = NILAI AKTUAL inverter
//	       (desired dipisah); ack_fail mengembalikan desired.
//	P1-2 : device_ts dari firmware (valid ±24 jam) → data buffer offline salah waktu
//	P1-3 : payload_id + unique(device_id, ts) ON CONFLICT DO NOTHING → idempoten
//	P1-4 : agregasi harian ATOMIK via upsert tambah (tanpa read-modify-write);
//	       agregasi per jam ditangani continuous aggregate TimescaleDB
//	P1-7 : ambang alert per device (alert_config) + global
//	P1-8 : warning & over_load kini memicu alert
//	P1-15: server mengirim min/max register dalam antrean command
package main

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log"
	"math"
	"net/http"
	"strconv"
	"strings"
	"time"

	"github.com/jackc/pgx/v5"
)

// IngestOutcome — port IngestOutcome (status + body JSON persis respons HTTP).
type IngestOutcome struct {
	Status int
	Body   Obj
}

func ingOutcome(status int, body Obj) IngestOutcome {
	return IngestOutcome{Status: status, Body: body}
}

// v_f64 (Rust): finite saja, selain itu default.
func ingVF64(b Obj, key string, def float64) float64 {
	if f, ok := jFloat(b, key); ok && !math.IsNaN(f) && !math.IsInf(f, 0) {
		return f
	}
	return def
}

// v_arr_i64 (Rust): (nilai, hadir). Tidak hadir / bukan array → (nil,false).
func ingVArrI64(b Obj, key string) ([]int64, bool) {
	arr, ok := jGet(b, key).([]any)
	if !ok {
		return nil, false
	}
	out := make([]int64, len(arr))
	for i, x := range arr {
		f, ok := numFloat(x)
		if ok && !math.IsNaN(f) && !math.IsInf(f, 0) {
			out[i] = int64(f)
		}
	}
	return out, true
}

func extractRoomTemp(body Obj) *float64 {
	for _, k := range []string{
		"room_temp", "roomTemp", "room_temp_c", "roomTempC",
		"dht_temp", "dhtTemp", "dht22_temp", "dht22Temp",
		"ambient_temp", "ambientTemp", "suhu_ruangan", "suhuRuangan",
		"env_temp", "envTemp",
	} {
		if v, ok := jFloat(body, k); ok && !math.IsNaN(v) && !math.IsInf(v, 0) && v >= -40.0 && v <= 100.0 {
			out := jsRound(v*10.0) / 10.0
			return &out
		}
	}
	for _, okKey := range []string{"dht22", "dht"} {
		if sub := jObj(body, okKey); sub != nil {
			for _, k := range []string{"temp", "temp_c", "tempC", "temperature", "suhu"} {
				if v, ok := jFloat(sub, k); ok && !math.IsNaN(v) && !math.IsInf(v, 0) && v >= -40.0 && v <= 100.0 {
					out := jsRound(v*10.0) / 10.0
					return &out
				}
			}
		}
	}
	return nil
}

type ingAlertCfg struct {
	LowSoc    float64
	HighTemp  float64
	OverloadW *float64
}

func ingAlertCfgFromObj(m Obj) ingAlertCfg {
	cfg := ingAlertCfg{LowSoc: 20.0, HighTemp: 50.0}
	if f, ok := jFloat(m, "low_soc_pct"); ok {
		cfg.LowSoc = f
	}
	if f, ok := jFloat(m, "high_temp_c"); ok {
		cfg.HighTemp = f
	}
	if f, ok := jFloat(m, "overload_w"); ok {
		v := f
		cfg.OverloadW = &v
	}
	return cfg
}

// resolve_alert_cfg (Rust): alert_config device (objek non-kosong) menang; else global.
func ingResolveAlertCfg(ctx context.Context, s *AppState, deviceAlertJSON *string) ingAlertCfg {
	if deviceAlertJSON != nil {
		if m := parseObjText(*deviceAlertJSON); m != nil && len(m) > 0 {
			return ingAlertCfgFromObj(m)
		}
	}
	var global *string
	_ = s.Pool.QueryRow(ctx, "SELECT value FROM app_settings WHERE key = 'alert_thresholds'").Scan(&global)
	var m Obj
	if global != nil {
		m = parseObjText(*global)
	}
	return ingAlertCfgFromObj(m)
}

// alert_recent (Rust): ada alert tipe sama dalam `hours` terakhir?
func ingAlertRecent(ctx context.Context, s *AppState, deviceID, atype string, hours int64) bool {
	var n int64
	err := s.Pool.QueryRow(ctx,
		"SELECT COUNT(1) FROM alerts WHERE device_id = $1 AND type = $2 AND ts >= now() - ($3 || ' hours')::interval",
		deviceID, atype, strconv.FormatInt(hours, 10)).Scan(&n)
	if err != nil {
		return false
	}
	return n > 0
}

func ingRaiseAlert(ctx context.Context, s *AppState, deviceID, deviceName, atype, severity, message string, dedupHours int64, notifyEv *string) {
	if ingAlertRecent(ctx, s, deviceID, atype, dedupHours) {
		return
	}
	delivered := false
	if notifyEv != nil {
		delivered = notifyDeviceEvent(ctx, s, deviceID, *notifyEv, message).Delivered
	}
	_, _ = s.Pool.Exec(ctx,
		"INSERT INTO alerts (id, device_id, type, severity, message, delivered) VALUES ($1,$2,$3,$4,$5,$6)",
		genID(), deviceID, atype, severity, message, delivered)
	_ = deviceName // label dipakai notifier via lookup device
}

// ingestInner — port process_ingest (Rust). Dipakai ingestHandler DAN admin simulate-ingest.
//
// Signature (dipakai admin handler): token = device token mentah (header x-device-token,
// boleh ""), body = objek JSON persis body POST /api/ingest (angka json.Number/float64).
// Return: status HTTP + body JSON persis respons ingest.
func ingestInner(s *AppState, ctx context.Context, token string, body Obj) IngestOutcome {
	// ---------- 1. auth token ----------
	if token == "" {
		return ingOutcome(401, Obj{"error": "missing_token"})
	}

	// ---------- rate limit per token ----------
	{
		now := nowMs()
		win := uint64(now / 60_000)
		s.mu.Lock()
		if s.ingestRL == nil {
			s.ingestRL = map[string]rlEntry{}
		}
		e, ok := s.ingestRL[token]
		if !ok {
			e = rlEntry{Count: 0, Window: win}
		}
		if e.Window != win {
			e = rlEntry{Count: 0, Window: win}
		}
		e.Count++
		s.ingestRL[token] = e
		s.mu.Unlock()
		if int(e.Count) > s.Cfg.IngestRatePerMin {
			return ingOutcome(429, Obj{"error": "rate_limited"})
		}
	}

	tokenHash := sha256Hex(token)
	var deviceID, deviceName, profileKey string
	var locKey, alertConfig, subStatus *string
	var trialStarted, expiresAt *time.Time
	err := s.Pool.QueryRow(ctx,
		"SELECT d.id, d.name, d.profile_key, d.loc_key, d.alert_config::text, d.trial_started_at, "+
			"s.status AS sub_status, s.expires_at "+
			"FROM devices d LEFT JOIN subscriptions s ON s.device_id = d.id "+
			"WHERE d.token_hash = $1", tokenHash).
		Scan(&deviceID, &deviceName, &profileKey, &locKey, &alertConfig, &trialStarted, &subStatus, &expiresAt)
	if err != nil {
		if errors.Is(err, pgx.ErrNoRows) {
			return ingOutcome(401, Obj{"error": "invalid_token"})
		}
		return ingOutcome(500, Obj{"error": "internal", "detail": err.Error()})
	}

	// ---------- 2. gate langganan (F-6) ----------
	nowGate := time.Now().UTC()
	subOk := subStatus != nil && *subStatus == "active" && expiresAt != nil && expiresAt.After(nowGate)

	// Trial 14 hari (Fase 0): hanya device tanpa subscription yang belum pernah
	// trial. Trial baru dicatat setelah payload berhasil didecode (lihat step 4),
	// sehingga percobaan ingest yang tidak valid tidak menghabiskan masa trial.
	trialEligible := !subOk && subStatus == nil && trialStarted == nil

	// Bisa saja admin mengaktifkan langganan tepat saat ingest berjalan.
	if !subOk {
		var st string
		var exp time.Time
		if err := s.Pool.QueryRow(ctx, "SELECT status, expires_at FROM subscriptions WHERE device_id = $1", deviceID).
			Scan(&st, &exp); err == nil {
			subOk = st == "active" && exp.After(time.Now().UTC())
		}
	}

	if !subOk && !trialEligible {
		return ingOutcome(402, Obj{
			"error":   "subscription_expired",
			"message": "HTTP 402 — perpanjang langganan untuk melanjutkan ingest. Gateway memasuki mode buffer offline.",
		})
	}

	// ---------- 3. payload_id idempotensi (P1-3) ----------
	payloadID := strings.TrimSpace(jStr(body, "payload_id"))
	if payloadID != "" {
		tag, err := s.Pool.Exec(ctx,
			"INSERT INTO ingest_dedupe (device_id, payload_id, ts) VALUES ($1,$2,now()) ON CONFLICT DO NOTHING",
			deviceID, payloadID)
		inserted := int64(0)
		if err == nil {
			inserted = tag.RowsAffected()
		}
		if inserted == 0 {
			// payload sudah pernah diproses — jangan eksekusi ulang command
			return ingOutcome(200, Obj{
				"ok": true, "readingId": nil, "duplicate": true,
				"ts": iso(time.Now().UTC()), "bufferedMode": true, "commands": []any{},
			})
		}
	}

	// ---------- 4. decode ----------
	decoderJSON, writableJSON := "{}", "[]"
	{
		var dj, wj string
		if err := s.Pool.QueryRow(ctx,
			"SELECT decoder_json::text, writable_json::text FROM profiles WHERE key = $1", profileKey).
			Scan(&dj, &wj); err == nil {
			decoderJSON, writableJSON = dj, wj
		}
	}

	intervalSec := clamp(ingVF64(body, "interval_sec", 300.0), 1.0, 3600.0)
	kw := intervalSec / 3600.0

	inputRaw, hasInput := ingVArrI64(body, "input_raw")
	holdingRaw, hasHolding := ingVArrI64(body, "holding_raw")
	var holdingForDecode []int64
	if hasHolding {
		holdingForDecode = holdingRaw
	}

	var r DerivedReading
	if hasInput {
		dec := parseDecoder(decoderJSON)
		decoded := decodeRegisters(dec, inputRaw, holdingForDecode)
		r = deriveReading(decoded.Fields)
		_ = decoded.Holding // Rust: let (r, _holding_map) = r;
		// Kompatibilitas firmware InverterHub: pada profil Deye telemetri dibaca dari
		// holding FC03 0..279 dan dikirim terpisah (input_raw pendek/nol). Bila hasil
		// decode dari input semuanya nol tetapi holding_raw lebih panjang, decode
		// ulang dari holding_raw. Firmware PolarBear mengirim keduanya sama, jadi
		// jalur normal tidak berubah.
		if hasHolding && len(holdingRaw) > len(inputRaw) &&
			r.PvW == 0 && r.LoadW == 0 && r.BattW == 0 && r.Soc == 0 && r.GridW == 0 {
			r2 := deriveReading(decodeRegisters(dec, holdingRaw, holdingForDecode).Fields)
			if r2.PvW != 0 || r2.LoadW != 0 || r2.BattW != 0 || r2.Soc != 0 || r2.GridW != 0 {
				r = r2
			}
		}
		if okv, isBool := jGet(body, "ok").(bool); isBool && !okv && r.Fault == 0 {
			r.Fault = 1
		}
	} else {
		// mode legacy {pvW, loadW, ...} — kompatibilitas transisi (R-05)
		faultF := jsRound(ingVF64(body, "fault", 0.0))
		if faultF < 0 {
			faultF = 0
		}
		r = DerivedReading{
			PvW:     ingVF64(body, "pvW", 0.0),
			LoadW:   ingVF64(body, "loadW", 0.0),
			BattW:   ingVF64(body, "battW", 0.0),
			Soc:     clamp(ingVF64(body, "soc", 50.0), 0.0, 100.0),
			GridW:   ingVF64(body, "gridW", 0.0),
			TempC:   ingVF64(body, "tempC", 28.0),
			Fault:   int64(faultF),
			Warning: 0,
			BatV:    ingVF64(body, "batV", 0.0),
			GridV:   ingVF64(body, "gridV", 0.0),
		}
	}

	// ---------- 4b. mulai trial (Fase 0) ----------
	// Payload sudah valid; amankan klaim trial secara atomik. Hanya satu request
	// yang bisa memulai trial untuk satu device (once per device).
	if trialEligible && !subOk {
		trialDays := int64(14)
		var daysPtr *int64
		if err := s.Pool.QueryRow(ctx,
			"SELECT days::bigint FROM plans WHERE key = 'trial' AND active = true").Scan(&daysPtr); err == nil && daysPtr != nil {
			trialDays = *daysPtr
		}
		if trialDays < 1 {
			trialDays = 1
		}

		tx, err := s.Pool.Begin(ctx)
		if err != nil {
			log.Printf("trial tx gagal untuk %s: %v", deviceID, err)
			return ingOutcome(500, Obj{"error": "internal", "detail": "trial_start_failed"})
		}
		var claimedID string
		errClaim := tx.QueryRow(ctx,
			"UPDATE devices SET trial_started_at = now() WHERE id = $1 AND trial_started_at IS NULL RETURNING id",
			deviceID).Scan(&claimedID)
		switch {
		case errClaim == nil:
			_, errIns := tx.Exec(ctx,
				"INSERT INTO subscriptions "+
					"(id, device_id, plan, status, starts_at, expires_at, price_rp, updated_at) "+
					"VALUES ($1,$2,'trial','active',now(), now() + ($3::int * INTERVAL '1 day'), 0, now()) "+
					"ON CONFLICT (device_id) DO NOTHING",
				genID(), deviceID, int32(trialDays))
			if errIns != nil {
				_ = tx.Rollback(ctx)
				log.Printf("trial insert gagal untuk %s: %v", deviceID, errIns)
				return ingOutcome(500, Obj{"error": "internal", "detail": "trial_start_failed"})
			}
			_, _ = tx.Exec(ctx,
				"INSERT INTO alerts (id, device_id, type, severity, message) VALUES ($1,$2,'trial_started','info',$3)",
				genID(), deviceID,
				fmt.Sprintf("Masa trial %d hari dimulai. Aktifkan paket sebelum berakhir untuk melanjutkan ingest.", trialDays))
			if err := tx.Commit(ctx); err != nil {
				log.Printf("trial commit gagal untuk %s: %v", deviceID, err)
				return ingOutcome(500, Obj{"error": "internal", "detail": "trial_start_failed"})
			}
		case errors.Is(errClaim, pgx.ErrNoRows):
			// Request lain sudah mengklaim trial; lanjutkan ingest.
			_ = tx.Rollback(ctx)
		default:
			_ = tx.Rollback(ctx)
			log.Printf("trial claim gagal untuk %s: %v", deviceID, errClaim)
			return ingOutcome(500, Obj{"error": "internal", "detail": "trial_start_failed"})
		}
	}

	// ---------- 5. waktu baca (P1-2) ----------
	nowT := time.Now().UTC()
	nowMsI := nowT.UnixMilli()
	ts := nowT
	tsSource := "server"
	if dts, ok := jFloat(body, "device_ts"); ok {
		ms := dts
		if ms > 1e12 {
			ms /= 1000.0 // dikirim dalam milidetik
		} else {
			ms *= 1000.0 // detik
		}
		devMs := int64(ms) // trunc toward zero, seperti `as i64` Rust
		// drift <= 24 jam, ditulis tanpa pengurangan agar devMs ekstrem tidak overflow
		if devMs >= nowMsI-24*3600*1000 && devMs <= nowMsI+24*3600*1000 {
			ts = time.UnixMilli(devMs).UTC()
			tsSource = "device"
		}
	}

	// ---------- 6. delta energi (presisi penuh, P0-1) ----------
	pvWh, loadWh := fin(r.PvW*kw), fin(r.LoadW*kw)
	battChargeWh, battDischargeWh, gridImportWh := 0.0, 0.0, 0.0
	if r.BattW < 0.0 {
		battChargeWh = fin(-r.BattW * kw)
	}
	if r.BattW > 0.0 {
		battDischargeWh = fin(r.BattW * kw)
	}
	if r.GridW > 0.0 {
		gridImportWh = fin(r.GridW * kw)
	}

	// ---------- 7. simpan reading (idempoten per device+ts) ----------
	roomTempC := extractRoomTemp(body)
	readingID := genID()
	var returnedID string
	err = s.Pool.QueryRow(ctx,
		"INSERT INTO readings "+
			"(id, device_id, ts, ts_source, pv_w, load_w, batt_w, soc, grid_w, grid_v, bat_v, temp_c, room_temp_c, fault, warning, "+
			"pv_wh, load_wh, batt_charge_wh, batt_discharge_wh, grid_import_wh) "+
			"VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20) "+
			"ON CONFLICT (device_id, ts) DO NOTHING RETURNING id",
		readingID, deviceID, ts, tsSource,
		fin(r.PvW), fin(r.LoadW), fin(r.BattW), fin(r.Soc), fin(r.GridW),
		fin(r.GridV), fin(r.BatV), fin(r.TempC), ptrVal(roomTempC),
		int32(r.Fault), int32(r.Warning),
		pvWh, loadWh, battChargeWh, battDischargeWh, gridImportWh).Scan(&returnedID)
	if err != nil && !errors.Is(err, pgx.ErrNoRows) {
		return ingOutcome(500, Obj{"error": "internal", "detail": err.Error()})
	}
	if errors.Is(err, pgx.ErrNoRows) {
		// reading dengan (device, ts) identik sudah pernah masuk — idempoten (P1-3)
		return ingOutcome(200, Obj{
			"ok": true, "readingId": nil, "duplicate": true,
			"ts": iso(ts), "intervalSec": intervalSec, "bufferedMode": true, "commands": []any{},
		})
	}

	// ---------- 8. status device online (hanya jika waktu baca segar) ----------
	if seenAt, ok := ingestFreshSeenAt(ts, nowT); ok {
		_, _ = s.Pool.Exec(ctx, "UPDATE devices SET status = 'online', last_seen_at = $2 WHERE id = $1", deviceID, seenAt)
	}

	// ---------- 9. agregasi harian ATOMIK (P0-1 + P1-4) ----------
	dayStr := jakartaDayString(ts)
	dayT, _ := parseDate(dayStr)
	hematKwh := (pvWh + battDischargeWh - battChargeWh)
	if hematKwh < 0 {
		hematKwh = 0
	}
	_, _ = s.Pool.Exec(ctx,
		"INSERT INTO daily_energy "+
			"(device_id, day, pv_kwh, load_kwh, batt_charge_kwh, batt_discharge_kwh, grid_import_kwh, hemat_kwh) "+
			"VALUES ($1,$2,$3,$4,$5,$6,$7,$8) "+
			"ON CONFLICT (device_id, day) DO UPDATE SET "+
			"pv_kwh = daily_energy.pv_kwh + EXCLUDED.pv_kwh, "+
			"load_kwh = daily_energy.load_kwh + EXCLUDED.load_kwh, "+
			"batt_charge_kwh = daily_energy.batt_charge_kwh + EXCLUDED.batt_charge_kwh, "+
			"batt_discharge_kwh = daily_energy.batt_discharge_kwh + EXCLUDED.batt_discharge_kwh, "+
			"grid_import_kwh = daily_energy.grid_import_kwh + EXCLUDED.grid_import_kwh, "+
			"hemat_kwh = GREATEST(0, "+
			"daily_energy.pv_kwh + EXCLUDED.pv_kwh "+
			"+ daily_energy.batt_discharge_kwh + EXCLUDED.batt_discharge_kwh "+
			"- daily_energy.batt_charge_kwh - EXCLUDED.batt_charge_kwh), "+
			"updated_at = now()",
		deviceID, dayT, pvWh/1000.0, loadWh/1000.0, battChargeWh/1000.0,
		battDischargeWh/1000.0, gridImportWh/1000.0, hematKwh/1000.0)

	// ---------- 10. sinkron cuaca harian (P1-1) ----------
	if locKey != nil {
		_, _ = s.Pool.Exec(ctx,
			"UPDATE daily_energy de SET weather_condition = COALESCE(w.condition, '-'), cloud_pct = COALESCE(w.cloud_pct, 50) "+
				"FROM devices dv LEFT JOIN weather_days w ON w.loc_key = dv.loc_key AND w.day = to_char(de.day, 'YYYY-MM-DD') "+
				"WHERE de.device_id = $1 AND de.day = $2 AND de.device_id = dv.id",
			deviceID, dayT)
	}

	// ---------- 11. alert (P1-7 per device + P1-8 warning/overload) ----------
	cfg := ingResolveAlertCfg(ctx, s, alertConfig)
	if r.Soc < cfg.LowSoc {
		msg := fmt.Sprintf("SOC %.0f%% — baterai hampir habis.", r.Soc)
		ingRaiseAlert(ctx, s, deviceID, deviceName, "low_soc", "warning", msg, 12, strPtr(EVLowSoc))
	}
	if r.TempC > cfg.HighTemp {
		msg := fmt.Sprintf("Suhu inverter %.1f°C — periksa ventilasi.", r.TempC)
		ingRaiseAlert(ctx, s, deviceID, deviceName, "high_temp", "warning", msg, 6, strPtr(EVHighTemp))
	}
	if r.Fault > 0 {
		msg := fmt.Sprintf("FAULT inverter — kode %d. Cek LCD inverter.", r.Fault)
		ingRaiseAlert(ctx, s, deviceID, deviceName, "fault", "critical", msg, 1, strPtr(EVFault))
	}
	if r.Warning > 0 {
		msg := fmt.Sprintf("Warning inverter — kode %d. Cek LCD inverter.", r.Warning)
		ingRaiseAlert(ctx, s, deviceID, deviceName, "warning", "warning", msg, 6, strPtr(EVWarning))
	}
	if cfg.OverloadW != nil && r.LoadW > *cfg.OverloadW {
		msg := fmt.Sprintf("Beban %.0f W > ambang %.0f W (over_load).", r.LoadW, *cfg.OverloadW)
		ingRaiseAlert(ctx, s, deviceID, deviceName, "over_load", "warning", msg, 1, strPtr(EVOverLoad))
	}

	// ---------- 12. hasil read-back command ----------
	for _, item := range jArr(body, "cmd_results") {
		cr, isObj := item.(Obj)
		if !isObj {
			continue
		}
		cid := jStr(cr, "id")
		var cmdDevice, label string
		var reg, value int32
		var oldShown, cmdKey *string
		if err := s.Pool.QueryRow(ctx,
			"SELECT device_id, reg, value, label, old_shown, key FROM commands WHERE id = $1", cid).
			Scan(&cmdDevice, &reg, &value, &label, &oldShown, &cmdKey); err != nil {
			continue
		}
		if cmdDevice != deviceID {
			continue
		}
		okResult := false
		if b, isBool := jGet(cr, "ok").(bool); isBool {
			okResult = b
		}
		readback, hasReadback := jFloat(cr, "readback")
		errorStr := jStrPtr(cr, "error")
		readbackStr := "-"
		if hasReadback {
			readbackStr = fmtF64(readback)
		}
		var detail string
		if okResult {
			v := readbackStr
			if !hasReadback {
				v = strconv.Itoa(int(value))
			}
			detail = fmt.Sprintf("read-back: %s", v)
		} else {
			errTxt := "mismatch"
			if errorStr != nil {
				errTxt = *errorStr
			}
			detail = fmt.Sprintf("gagal: %s (read-back: %s)", errTxt, readbackStr)
		}
		cmdStatus := "ack_ok"
		if !okResult {
			cmdStatus = "ack_fail"
		}
		_, _ = s.Pool.Exec(ctx,
			"UPDATE commands SET status = $2, result_at = $3, result_detail = $4 WHERE id = $1",
			cid, cmdStatus, time.Now().UTC(), detail)

		// P0-6: bila gagal, angkat keinginan dari `desired` (nilai UI kembali ke terlapor)
		if !okResult && cmdKey != nil {
			_, _ = s.Pool.Exec(ctx,
				"UPDATE device_settings SET desired = (COALESCE(desired::jsonb,'{}'::jsonb) - $2)::text WHERE device_id = $1",
				deviceID, *cmdKey)
		}

		newVal := strconv.Itoa(int(value))
		status := "ok"
		if !okResult {
			status = "fail"
		}
		audit(ctx, s.Pool, AuditEntry{
			DeviceID: &deviceID,
			UserID:   nil,
			Actor:    "device",
			Action:   "command_result",
			Target:   strPtr(fmt.Sprintf("%s (reg %d)", label, reg)),
			OldVal:   oldShown,
			NewVal:   &newVal,
			Status:   strPtr(status),
			Detail:   &detail,
		})
	}

	// ---------- 13. sinkron nilai AKTUAL dari holding_raw (P0-6) ----------
	// holding_raw[i] = isi register holding ke-i (firmware baca FC03 alamat 0..44),
	// sehingga nilai aktual register spec.reg = holding_raw[spec.reg].
	if hasHolding && len(holdingRaw) > 0 {
		writable := parseWritable(writableJSON)
		reported := Obj{}
		for _, spec := range writable {
			if spec.Reg < 0 || spec.Reg >= int64(len(holdingRaw)) {
				continue
			}
			raw := holdingRaw[spec.Reg]
			var v any
			if spec.Options != nil {
				if len(spec.Options) == 0 {
					v = nil
				} else {
					// Rust: opts.get(raw as usize % opts.len()) — raw negatif membungkus sebagai usize.
					idx := int(uint64(raw) % uint64(len(spec.Options)))
					v = spec.Options[idx]
				}
			} else if spec.Type != nil && *spec.Type == "bool" {
				v = raw == 1
			} else if spec.Choices != nil {
				// Pilihan eksplisit disimpan sebagai angka agar UI bisa
				// mencocokkan label tanpa kehilangan nilai register.
				v = raw
			} else {
				scale := 1.0
				if spec.Scale != nil {
					scale = *spec.Scale
				}
				v = fin(float64(raw) * scale)
			}
			reported[spec.ID] = v
		}
		if len(reported) > 0 {
			jsBytes, _ := json.Marshal(reported)
			_, _ = s.Pool.Exec(ctx,
				"INSERT INTO device_settings (device_id, values, synced_at) VALUES ($1,$2,now()) "+
					"ON CONFLICT (device_id) DO UPDATE SET "+
					"values = (COALESCE(device_settings.values::jsonb,'{}'::jsonb) || $2::jsonb)::text, "+
					"synced_at = now()",
				deviceID, string(jsBytes))
		}
	}

	// ---------- 14. antrean write utk device (P1-15: kirim min/max) ----------
	type ingPendingCmd struct {
		ID    string
		Reg   int32
		Value int32
	}
	var pending []ingPendingCmd
	rows, err := s.Pool.Query(ctx,
		"SELECT id, reg, value FROM commands WHERE device_id = $1 AND status = 'pending' ORDER BY created_at ASC LIMIT 5",
		deviceID)
	if err == nil {
		for rows.Next() {
			var p ingPendingCmd
			if err := rows.Scan(&p.ID, &p.Reg, &p.Value); err == nil {
				pending = append(pending, p)
			}
		}
		rows.Close()
	}

	if len(pending) > 0 {
		ids := make([]string, len(pending))
		for i, p := range pending {
			ids[i] = p.ID
		}
		_, _ = s.Pool.Exec(ctx, "UPDATE commands SET status = 'sent', sent_at = $2 WHERE id = ANY($1)", ids, time.Now().UTC())
	}

	writable := parseWritable(writableJSON)
	commands := []any{}
	for _, p := range pending {
		o := Obj{"id": p.ID, "reg": p.Reg, "value": p.Value}
		var spec *WritableSpec
		for i := range writable {
			if writable[i].Reg == int64(p.Reg) {
				spec = &writable[i]
				break
			}
		}
		if spec != nil {
			scale := 1.0
			if spec.Scale != nil {
				scale = *spec.Scale
			}
			// Opsi/bool tidak punya min/max eksplisit di profil; gateway tetap
			// butuh rentang agar register diizinkan (P1-15). Turunkan dari tipe.
			mn, mx := spec.Min, spec.Max
			if spec.Options != nil {
				zero := 0.0
				top := float64(len(spec.Options) - 1)
				if len(spec.Options) == 0 {
					top = 0.0 // Rust: len.saturating_sub(1)
				}
				mn, mx = &zero, &top
			} else if spec.Type != nil && *spec.Type == "bool" {
				zero, one := 0.0, 1.0
				mn, mx = &zero, &one
			} else if spec.Choices != nil {
				if len(spec.Choices) == 0 {
					mn, mx = nil, nil // Rust: reduce() atas iterator kosong = None
				} else {
					lo := float64(spec.Choices[0].Value)
					hi := lo
					for _, c := range spec.Choices[1:] {
						if fv := float64(c.Value); fv < lo {
							lo = fv
						} else if fv > hi {
							hi = fv
						}
					}
					mn, mx = &lo, &hi
				}
			}
			if mn != nil {
				o["min"] = int64(jsRound(*mn / scale))
			}
			if mx != nil {
				o["max"] = int64(jsRound(*mx / scale))
			}
		}
		commands = append(commands, o)
	}

	return ingOutcome(200, Obj{
		"ok":           true,
		"readingId":    readingID,
		"ts":           iso(ts),
		"intervalSec":  intervalSec,
		"bufferedMode": false,
		"commands":     commands,
	})
}

// ingParseBodyObj: body wajib objek JSON non-kosong (serde_json::from_str + is_object Rust).
func ingParseBodyObj(r *http.Request) (Obj, error) {
	data, err := io.ReadAll(r.Body)
	if err != nil {
		return nil, err
	}
	if len(bytes.TrimSpace(data)) == 0 {
		return nil, fmt.Errorf("empty body")
	}
	dec := json.NewDecoder(bytes.NewReader(data))
	dec.UseNumber()
	var m Obj
	if err := dec.Decode(&m); err != nil {
		return nil, err
	}
	if m == nil {
		return nil, fmt.Errorf("not an object")
	}
	// sisa non-whitespace setelah objek pertama → invalid (from_str Rust menolak trailing)
	var extra any
	if err := dec.Decode(&extra); err != io.EOF {
		if err == nil {
			return nil, fmt.Errorf("trailing data")
		}
		return nil, err
	}
	return m, nil
}

// ingestHandler — POST /api/ingest (port ingest_route).
func ingestHandler(s *AppState, r *http.Request) (*Res, *ApiError) {
	token := strings.TrimSpace(r.Header.Get("x-device-token"))
	body, err := ingParseBodyObj(r)
	if err != nil {
		return nil, errBad("invalid_body")
	}
	out := ingestInner(s, r.Context(), token, body)
	return resJSON(out.Status, out.Body), nil
}

// ingestFreshSeenAt memeriksa kesegaran timestamp reading (toleransi clock skew +5 menit)
// dan meng-clamp last_seen_at ke waktu server agar sweep offline akurat.
func ingestFreshSeenAt(ts, nowT time.Time) (time.Time, bool) {
	if ts.Before(nowT.Add(-15*time.Minute)) || ts.After(nowT.Add(5*time.Minute)) {
		return time.Time{}, false
	}
	if ts.After(nowT) {
		return nowT, true
	}
	return ts, true
}
