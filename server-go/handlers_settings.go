// POST /api/settings + GET /api/device-settings — port dari settings.rs (F-5, DR-24)
// dengan perbaikan P0-6: `values` = nilai terlapor (dari inverter), `desired`
// dipisah; write antrean tidak lagi menimpa nilai aktual secara optimistis.
package main

import (
	"bytes"
	"encoding/json"
	"fmt"
	"math"
	"net/http"
	"strconv"
	"strings"
	"time"

	"github.com/jackc/pgx/v5"
)

func setStrPtr(s string) *string { return &s }

// setF64Display: Rust f64 Display `{}` — 230.0 -> "230", 0.5 -> "0.5".
func setF64Display(v float64) string {
	if math.IsNaN(v) || math.IsInf(v, 0) {
		// Rust Display: "NaN" / "inf" / "-inf"
		if math.IsNaN(v) {
			return "NaN"
		}
		if math.IsInf(v, 1) {
			return "inf"
		}
		return "-inf"
	}
	return strconv.FormatFloat(v, 'f', -1, 64)
}

// setValuePlain: Rust Value::to_string() untuk nilai non-string
// (serde Number ryu: float integral "230.0"; bool "true"; null "null").
func setValuePlain(v any) string {
	switch x := v.(type) {
	case nil:
		return "null"
	case string:
		return x
	case bool:
		return strconv.FormatBool(x)
	case int64:
		return strconv.FormatInt(x, 10)
	case int:
		return strconv.Itoa(x)
	case float64:
		s := strconv.FormatFloat(x, 'g', -1, 64)
		if !strings.ContainsAny(s, ".eEnN") {
			s += ".0"
		}
		return s
	case json.Number:
		// angka JSON asli tetap verbatim
		return x.String()
	default:
		data, err := json.Marshal(v)
		if err != nil {
			return fmt.Sprintf("%v", v)
		}
		return string(data)
	}
}

// setValueToRustString: jalur options Rust — string apa adanya,
// nilai lain Value::to_string().trim_matches('"').
func setValueToRustString(v any) string {
	if str, ok := v.(string); ok {
		return str
	}
	return strings.Trim(setValuePlain(v), "\"")
}

func setToFloat(v any) (float64, bool) {
	switch x := v.(type) {
	case json.Number:
		f, err := x.Float64()
		return f, err == nil
	case float64:
		return x, true
	case int64:
		return float64(x), true
	case int:
		return float64(x), true
	}
	return 0, false
}

// setAsI64: serde_json Value::as_i64 — hanya integer asli (bukan 1.5/1.0 float).
func setAsI64(v any) (int64, bool) {
	switch x := v.(type) {
	case json.Number:
		i, err := x.Int64()
		return i, err == nil
	case int64:
		return x, true
	case int:
		return int64(x), true
	}
	return 0, false
}

func setParseAny(js string) any {
	dec := json.NewDecoder(bytes.NewReader([]byte(js)))
	dec.UseNumber()
	var v any
	if err := dec.Decode(&v); err != nil {
		return nil
	}
	return v
}

func setParseObj(js string) Obj {
	v := setParseAny(js)
	if m, ok := v.(Obj); ok {
		return m
	}
	return nil
}

// setCmdRateRetry: cek CmdRL; kembalikan (retrySec, limited).
func setCmdRateRetry(s *AppState, deviceID string, nowMsVal int64) (int64, bool) {
	s.mu.Lock()
	defer s.mu.Unlock()
	last := s.CmdRL[deviceID]
	if nowMsVal-last < 10_000 {
		retry := int64(math.Ceil(float64(10_000-(nowMsVal-last)) / 1000.0))
		return retry, true
	}
	return 0, false
}

// POST /api/settings
func queueSettingHandler(s *AppState, r *http.Request) (*Res, *ApiError) {
	user, e := requireAuthWritable(s, r)
	if e != nil {
		return nil, e
	}
	b, _ := decodeObj(r)
	deviceID := jStr(b, "deviceId")
	key := jStr(b, "key")
	value, hasValue := b["value"]
	if !hasValue {
		value = nil // Value::Null
	}
	confirmDanger := jBool(b, "confirmDanger")

	if deviceID == "" || key == "" {
		return nil, errBad("missing_fields")
	}
	ctx := r.Context()

	dev, err := fetchDevice(ctx, s.Pool, deviceID)
	if err != nil {
		return nil, errDB(err)
	}
	device := deviceVisibleTo(user, dev)
	if device == nil {
		return nil, errNotFound()
	}

	var writableJSON string
	err = s.Pool.QueryRow(ctx, "SELECT writable_json FROM profiles WHERE key = $1", device.ProfileKey).Scan(&writableJSON)
	if err == pgx.ErrNoRows {
		return nil, errBad("no_profile")
	}
	if err != nil {
		return nil, errDB(err)
	}
	writable := parseWritable(writableJSON)
	var spec *WritableSpec
	for i := range writable {
		if writable[i].ID == key {
			spec = &writable[i]
			break
		}
	}
	if spec == nil {
		return nil, errBad("not_writable")
	}

	// validasi nilai (port v1)
	var numeric int64
	isBoolType := spec.Type != nil && *spec.Type == "bool"
	if isBoolType {
		switch v := value.(type) {
		case bool:
			if v {
				numeric = 1
			}
		case string:
			if v == "true" {
				numeric = 1
			}
		case json.Number:
			if i, ok := setAsI64(v); ok && i == 1 {
				numeric = 1
			}
		default:
			// 0
		}
	} else if spec.Options != nil {
		vs := setValueToRustString(value)
		found := false
		for idx, o := range spec.Options {
			if o == vs {
				numeric = int64(idx)
				found = true
				break
			}
		}
		if !found {
			return nil, errBad("bad_value").with("detail", "nilai tidak ada di daftar opsi profil")
		}
	} else if spec.Choices != nil {
		var picked *int64
		switch v := value.(type) {
		case json.Number:
			if iv, ok := setAsI64(v); ok {
				for _, c := range spec.Choices {
					if c.Value == iv {
						picked = &iv
						break
					}
				}
			}
		case string:
			for _, c := range spec.Choices {
				if c.Label == v {
					cv := c.Value
					picked = &cv
					break
				}
			}
			if picked == nil {
				if iv, perr := strconv.ParseInt(v, 10, 64); perr == nil {
					for _, c := range spec.Choices {
						if c.Value == iv {
							picked = &iv
							break
						}
					}
				}
			}
		}
		if picked == nil {
			return nil, errBad("bad_value").with("detail", "nilai tidak ada di daftar pilihan profil")
		}
		numeric = *picked
	} else {
		scale := 1.0
		if spec.Scale != nil {
			scale = *spec.Scale
		}
		rawF, okF := setToFloat(value)
		if !okF {
			rawF = math.NaN()
		}
		numericF := jsRound(rawF / scale)
		outOfRange := math.IsNaN(numericF) || math.IsInf(numericF, 0)
		if spec.Min != nil && numericF < jsRound(*spec.Min/scale) {
			outOfRange = true
		}
		if spec.Max != nil && numericF > jsRound(*spec.Max/scale) {
			outOfRange = true
		}
		if outOfRange {
			minStr := "?"
			if spec.Min != nil {
				minStr = setF64Display(*spec.Min)
			}
			maxStr := "?"
			if spec.Max != nil {
				maxStr = setF64Display(*spec.Max)
			}
			suffix := ""
			if scale != 1.0 {
				suffix = fmt.Sprintf(" (skala %s)", setF64Display(scale))
			}
			rentang := fmt.Sprintf("rentang aman profil: %s–%s%s", minStr, maxStr, suffix)
			return nil, errBad("out_of_range").with("detail", rentang)
		}
		numeric = int64(numericF)
	}

	// danger → wajib konfirmasi eksplisit (DR-24)
	if spec.Danger != nil && *spec.Danger && !confirmDanger {
		return nil, newApiError(http.StatusPreconditionRequired, "danger_confirm_required").with("label", spec.Label)
	}

	// rate limit 1 command/device/10s (DR-24)
	nowMsVal := nowMs()
	if retry, limited := setCmdRateRetry(s, deviceID, nowMsVal); limited {
		return nil, newApiError(http.StatusTooManyRequests, "rate_limited").with("retryInSec", retry)
	}

	// nilai lama (dari reported; fallback desired) utk audit
	var curValues, curDesired string
	var hasCur bool
	err = s.Pool.QueryRow(ctx, "SELECT values, desired FROM device_settings WHERE device_id = $1", deviceID).Scan(&curValues, &curDesired)
	if err == nil {
		hasCur = true
	} else if err != pgx.ErrNoRows {
		return nil, errDB(err)
	}
	_ = curDesired
	var oldValue any // nil = Value::Null
	if hasCur {
		if reported := setParseObj(curValues); reported != nil {
			if v, ok := reported[key]; ok {
				oldValue = v
			}
		}
	}

	// antrean harus kosong (satu perintah dalam penerbangan)
	var inflight int64
	if err := s.Pool.QueryRow(ctx,
		"SELECT COUNT(1) FROM commands WHERE device_id = $1 AND status IN ('pending','sent')", deviceID).Scan(&inflight); err != nil {
		return nil, errDB(err)
	}
	if inflight > 0 {
		return nil, newApiError(http.StatusConflict, "queue_busy").with("detail", "perintah sebelumnya belum dikonfirmasi device")
	}

	s.mu.Lock()
	s.CmdRL[deviceID] = nowMsVal
	s.mu.Unlock()

	scale := 1.0
	if spec.Scale != nil {
		scale = *spec.Scale
	}
	var shownNew any
	if spec.Options != nil {
		shownNew = spec.Options[int(numeric)%len(spec.Options)]
	} else if isBoolType {
		shownNew = numeric == 1
	} else if spec.Choices != nil {
		shownNew = numeric
	} else {
		shownNew = float64(numeric) * scale
	}
	var shownOld *string
	if oldValue != nil {
		if spec.Options != nil {
			if str, ok := oldValue.(string); ok {
				shownOld = &str
			}
		} else if isBoolType {
			if bv, ok := oldValue.(bool); ok {
				str := strconv.FormatBool(bv)
				shownOld = &str
			}
		} else if fv, ok := setToFloat(oldValue); ok {
			str := setF64Display(fv / scale)
			shownOld = &str
		}
	}

	cmdID := genID()
	actorLabelDetail := "client"
	if user.Role == "admin" {
		actorLabelDetail = "admin"
	}
	if _, err := s.Pool.Exec(ctx,
		"INSERT INTO commands (id, device_id, reg, value, label, key, old_shown, detail) VALUES ($1,$2,$3,$4,$5,$6,$7,$8)",
		cmdID, deviceID, int32(spec.Reg), int32(numeric), spec.Label, key, strPtrVal(shownOld),
		fmt.Sprintf("via UI oleh %s", actorLabelDetail)); err != nil {
		return nil, errDB(err)
	}

	// P0-6: simpan keinginan di `desired` — `values` (terlapor) tidak disentuh
	// sampai read-back device menyatakan berhasil.
	desiredBytes, _ := json.Marshal(Obj{key: shownNew})
	_, _ = s.Pool.Exec(ctx,
		"INSERT INTO device_settings (device_id, desired) VALUES ($1, $2) ON CONFLICT (device_id) DO UPDATE SET desired = (COALESCE(device_settings.desired::jsonb,'{}'::jsonb) || $2::jsonb)::text",
		deviceID, string(desiredBytes))

	plainNew := setValuePlain(shownNew)
	actorStr := ""
	if user.Role == "admin" {
		actorStr = "admin"
	} else {
		actorStr = fmt.Sprintf("client:%s", user.Email)
	}
	targetStr := fmt.Sprintf("%s (reg %d)", spec.Label, spec.Reg)
	detailStr := fmt.Sprintf("command %s menunggu device (FC6 + read-back)", cmdID)
	audit(ctx, s.Pool, AuditEntry{
		DeviceID: &deviceID,
		UserID:   &user.ID,
		Actor:    actorStr,
		Action:   "write_setting",
		Target:   &targetStr,
		OldVal:   shownOld,
		NewVal:   &plainNew,
		Status:   setStrPtr("queued"),
		Detail:   &detailStr,
	})

	actorLabel := "client"
	if user.Role == "admin" {
		actorLabel = "admin"
	}
	var alertMsg string
	if shownOld != nil {
		alertMsg = fmt.Sprintf("Pengaturan \"%s\" diubah %s → %s oleh %s — menunggu konfirmasi read-back.", spec.Label, *shownOld, plainNew, actorLabel)
	} else {
		alertMsg = fmt.Sprintf("Pengaturan \"%s\" diubah ke %s oleh %s — menunggu konfirmasi read-back.", spec.Label, plainNew, actorLabel)
	}
	_, _ = s.Pool.Exec(ctx,
		"INSERT INTO alerts (id, device_id, type, severity, message) VALUES ($1,$2,'setting_changed','info',$3)",
		genID(), deviceID, alertMsg)

	return resOk(Obj{"ok": true, "commandId": cmdID, "queued": true, "label": spec.Label}), nil
}

// GET /api/device-settings?deviceId=
func getDeviceSettingsHandler(s *AppState, r *http.Request) (*Res, *ApiError) {
	user, e := requireAuth(s, r)
	if e != nil {
		return nil, e
	}
	deviceID := r.URL.Query().Get("deviceId")
	if deviceID == "" {
		return nil, errBad("missing_deviceId")
	}
	ctx := r.Context()
	dev, err := fetchDevice(ctx, s.Pool, deviceID)
	if err != nil {
		return nil, errDB(err)
	}
	if deviceVisibleTo(user, dev) == nil {
		return nil, errNotFound()
	}

	var rowValues, rowDesired any
	emptyObj := Obj{}
	rowValues = emptyObj
	rowDesired = Obj{}
	var syncedAt *time.Time
	{
		var valsStr, desStr string
		var synced *time.Time
		err := s.Pool.QueryRow(ctx, "SELECT values, desired, synced_at FROM device_settings WHERE device_id = $1", deviceID).Scan(&valsStr, &desStr, &synced)
		if err == nil {
			if v := setParseAny(valsStr); v != nil {
				rowValues = v
			}
			if v := setParseAny(desStr); v != nil {
				rowDesired = v
			}
			syncedAt = synced
		} else if err != pgx.ErrNoRows {
			return nil, errDB(err)
		}
	}

	type setPendingRow struct {
		id, label, status string
		value             int32
		createdAt         time.Time
	}
	pendingRows := []setPendingRow{}
	{
		rows, qerr := s.Pool.Query(ctx,
			"SELECT id, label, value, status, created_at FROM commands WHERE device_id = $1 AND status IN ('pending','sent') ORDER BY created_at DESC LIMIT 10", deviceID)
		if qerr != nil {
			return nil, errDB(qerr)
		}
		defer rows.Close()
		for rows.Next() {
			var c setPendingRow
			if serr := rows.Scan(&c.id, &c.label, &c.value, &c.status, &c.createdAt); serr != nil {
				return nil, errDB(serr)
			}
			pendingRows = append(pendingRows, c)
		}
		if err := rows.Err(); err != nil {
			return nil, errDB(err)
		}
	}

	type setRecentRow struct {
		id, label, status      string
		value                  int32
		oldShown, resultDetail *string
		createdAt              time.Time
		resultAt               *time.Time
	}
	recentRows := []setRecentRow{}
	{
		rows, qerr := s.Pool.Query(ctx,
			"SELECT id, label, value, status, old_shown, result_detail, created_at, result_at FROM commands WHERE device_id = $1 AND status IN ('ack_ok','ack_fail','expired') ORDER BY created_at DESC LIMIT 10", deviceID)
		if qerr != nil {
			return nil, errDB(qerr)
		}
		defer rows.Close()
		for rows.Next() {
			var c setRecentRow
			if serr := rows.Scan(&c.id, &c.label, &c.value, &c.status, &c.oldShown, &c.resultDetail, &c.createdAt, &c.resultAt); serr != nil {
				return nil, errDB(serr)
			}
			recentRows = append(recentRows, c)
		}
		if err := rows.Err(); err != nil {
			return nil, errDB(err)
		}
	}

	pending := []any{}
	for _, c := range pendingRows {
		pending = append(pending, Obj{
			"id": c.id, "label": c.label, "value": c.value, "status": c.status, "createdAt": iso(c.createdAt),
		})
	}
	recent := []any{}
	for _, c := range recentRows {
		var resultAt any
		if c.resultAt != nil {
			resultAt = iso(*c.resultAt)
		}
		recent = append(recent, Obj{
			"id": c.id, "label": c.label, "value": c.value, "status": c.status,
			"oldShown": c.oldShown, "resultDetail": c.resultDetail, "createdAt": iso(c.createdAt), "resultAt": resultAt,
		})
	}
	var syncedAny any
	if syncedAt != nil {
		syncedAny = iso(*syncedAt)
	}
	return resOk(Obj{
		"values":   rowValues,
		"desired":  rowDesired,
		"syncedAt": syncedAny,
		"pending":  pending,
		"recent":   recent,
	}), nil
}
