// GET /api/reports + GET /api/export — port dari reports.rs (DR-21, F-9/F-10).
package main

import (
	"fmt"
	"net/http"
	"sort"
	"strconv"
	"strings"
	"time"
)

type repDayRow struct {
	pvKwh, loadKwh, battChargeKwh, battDischargeKwh float64
	gridImportKwh, hematKwh                         float64
	day, weatherCondition                           string
	cloudPct                                        float64
}

func repCurrentMonth() string {
	return currentJakartaMonth(time.Now().UTC())
}

func repParseYearMonth(month string) (int, int) {
	parts := strings.Split(month, "-")
	y := 2026
	m := 1
	if len(parts) > 0 {
		y = atoiDef(parts[0], 2026)
	}
	if len(parts) > 1 {
		m = atoiDef(parts[1], 1)
	}
	return y, m
}

func repPrevMonthStr(month string) string {
	y, m := repParseYearMonth(month)
	var d time.Time
	if m == 1 {
		d = time.Date(y-1, 12, 1, 0, 0, 0, 0, time.UTC)
	} else {
		d = time.Date(y, time.Month(m-1), 1, 0, 0, 0, 0, time.UTC)
	}
	return d.Format("2006-01") // d.to_string()[..7]
}

// repMonthBounds mengembalikan (awal, berikut) sebagai tanggal UTC tengah malam.
func repMonthBounds(month string) (time.Time, time.Time) {
	y, m := repParseYearMonth(month)
	start := time.Date(y, time.Month(m), 1, 0, 0, 0, 0, time.UTC)
	var next time.Time
	if m == 12 {
		next = time.Date(y+1, 1, 1, 0, 0, 0, 0, time.UTC)
	} else {
		next = time.Date(y, time.Month(m)+1, 1, 0, 0, 0, 0, time.UTC)
	}
	return start, next
}

func repDateStr(t time.Time) string { return t.Format("2006-01-02") }

// repRustNum: format angka seperti serde_json::Number::to_string (ryu) —
// float integral ditulis "85.0", bukan "85".
func repRustNum(v float64) string {
	s := strconv.FormatFloat(v, 'g', -1, 64)
	if !strings.ContainsAny(s, ".eEnN") {
		s += ".0"
	}
	return s
}

func repF(v float64) string { return repRustNum(round2(v)) }

func repCSVEscape(s string) string {
	s = strings.Trim(s, "\"")
	if strings.ContainsAny(s, "\"\n,") {
		return "\"" + strings.ReplaceAll(s, "\"", "\"\"") + "\""
	}
	return s
}

func repLast8Serial(device *DeviceFull) string {
	if device.Serial != nil {
		return *device.Serial
	}
	runes := []rune(device.ID)
	if len(runes) > 8 {
		runes = runes[len(runes)-8:]
	}
	return string(runes)
}

// GET /api/reports?deviceId=&month=YYYY-MM
func getReportsHandler(s *AppState, r *http.Request) (*Res, *ApiError) {
	user, e := requireAuth(s, r)
	if e != nil {
		return nil, e
	}
	q := r.URL.Query()
	deviceID := q.Get("deviceId")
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

	month := q.Get("month")
	if month == "" {
		month = repCurrentMonth()
	}
	rate := user.RateRpPerKwh

	months := []string{}
	{
		rows, qerr := s.Pool.Query(ctx, "SELECT DISTINCT to_char(day, 'YYYY-MM') FROM daily_energy WHERE device_id = $1", deviceID)
		if qerr != nil {
			return nil, errDB(qerr)
		}
		defer rows.Close()
		for rows.Next() {
			var m string
			if serr := rows.Scan(&m); serr != nil {
				return nil, errDB(serr)
			}
			months = append(months, m)
		}
		if err := rows.Err(); err != nil {
			return nil, errDB(err)
		}
	}
	sort.Strings(months)
	for i, j := 0, len(months)-1; i < j; i, j = i+1, j-1 {
		months[i], months[j] = months[j], months[i]
	}

	mStart, mEnd := repMonthBounds(month)
	monthRows := []repDayRow{}
	{
		rows, qerr := s.Pool.Query(ctx,
			"SELECT pv_kwh, load_kwh, batt_charge_kwh, batt_discharge_kwh, grid_import_kwh, hemat_kwh, to_char(day, 'YYYY-MM-DD'), weather_condition, cloud_pct FROM daily_energy WHERE device_id = $1 AND day >= $2 AND day < $3 ORDER BY day ASC",
			deviceID, repDateStr(mStart), repDateStr(mEnd))
		if qerr != nil {
			return nil, errDB(qerr)
		}
		defer rows.Close()
		for rows.Next() {
			var d repDayRow
			if serr := rows.Scan(&d.pvKwh, &d.loadKwh, &d.battChargeKwh, &d.battDischargeKwh, &d.gridImportKwh, &d.hematKwh, &d.day, &d.weatherCondition, &d.cloudPct); serr != nil {
				return nil, errDB(serr)
			}
			monthRows = append(monthRows, d)
		}
		if err := rows.Err(); err != nil {
			return nil, errDB(err)
		}
	}

	// Jumlah request (reading masuk) per hari, tanggal Asia/Jakarta — untuk heatmap langganan.
	reqStart := mStart.Add(-7 * time.Hour)
	reqEnd := mEnd.Add(-7 * time.Hour)
	reqMap := map[string]int64{}
	{
		rows, qerr := s.Pool.Query(ctx,
			"SELECT to_char((ts AT TIME ZONE 'Asia/Jakarta')::date, 'YYYY-MM-DD'), count(*) FROM readings WHERE device_id = $1 AND ts >= $2 AND ts < $3 GROUP BY 1",
			deviceID, reqStart, reqEnd)
		if qerr != nil {
			return nil, errDB(qerr)
		}
		defer rows.Close()
		for rows.Next() {
			var day string
			var cnt int64
			if serr := rows.Scan(&day, &cnt); serr != nil {
				return nil, errDB(serr)
			}
			reqMap[day] = cnt
		}
		if err := rows.Err(); err != nil {
			return nil, errDB(err)
		}
	}

	pStart, pEnd := repMonthBounds(repPrevMonthStr(month))
	type repSums struct{ pv, load, charge, discharge, grid, hemat float64 }
	var prev repSums
	{
		rows, qerr := s.Pool.Query(ctx,
			"SELECT pv_kwh, load_kwh, batt_charge_kwh, batt_discharge_kwh, grid_import_kwh, hemat_kwh FROM daily_energy WHERE device_id = $1 AND day >= $2 AND day < $3",
			deviceID, repDateStr(pStart), repDateStr(pEnd))
		if qerr != nil {
			return nil, errDB(qerr)
		}
		defer rows.Close()
		for rows.Next() {
			var r6 repSums
			if serr := rows.Scan(&r6.pv, &r6.load, &r6.charge, &r6.discharge, &r6.grid, &r6.hemat); serr != nil {
				return nil, errDB(serr)
			}
			prev.pv += r6.pv
			prev.load += r6.load
			prev.charge += r6.charge
			prev.discharge += r6.discharge
			prev.grid += r6.grid
			prev.hemat += r6.hemat
		}
		if err := rows.Err(); err != nil {
			return nil, errDB(err)
		}
	}
	var totals repSums
	for _, d := range monthRows {
		totals.pv += d.pvKwh
		totals.load += d.loadKwh
		totals.charge += d.battChargeKwh
		totals.discharge += d.battDischargeKwh
		totals.grid += d.gridImportKwh
		totals.hemat += d.hematKwh
	}

	// weatherMix — dari weather_condition yang kini selalu terisi (perbaikan P1-1)
	conditions := []string{}
	seen := map[string]bool{}
	for _, d := range monthRows {
		if !seen[d.weatherCondition] {
			seen[d.weatherCondition] = true
			conditions = append(conditions, d.weatherCondition)
		}
	}
	sort.Strings(conditions)
	weatherMix := []any{}
	for _, c := range conditions {
		days := 0
		for _, d := range monthRows {
			if d.weatherCondition == c {
				days++
			}
		}
		weatherMix = append(weatherMix, Obj{"condition": c, "days": days})
	}

	daily := []any{}
	for _, d := range monthRows {
		daily = append(daily, Obj{
			"day": d.day, "pvKwh": round2(d.pvKwh), "loadKwh": round2(d.loadKwh), "hematKwh": round2(d.hematKwh),
			"hematRp": jsRound(d.hematKwh * rate), "gridImportKwh": round2(d.gridImportKwh),
			"battChargeKwh": round2(d.battChargeKwh), "battDischargeKwh": round2(d.battDischargeKwh),
			"weatherCondition": d.weatherCondition, "cloudPct": d.cloudPct,
			"requests": reqMap[d.day],
		})
	}

	return resOk(Obj{
		"month":  month,
		"months": months,
		"rate":   rate,
		"totals": Obj{
			"pvKwh": round2(totals.pv), "loadKwh": round2(totals.load),
			"battChargeKwh": round2(totals.charge), "battDischargeKwh": round2(totals.discharge),
			"gridImportKwh": round2(totals.grid), "hematKwh": round2(totals.hemat),
			"hematRp": jsRound(totals.hemat * rate),
		},
		"prev": Obj{
			"pvKwh": round2(prev.pv), "loadKwh": round2(prev.load),
			"battChargeKwh": round2(prev.charge), "battDischargeKwh": round2(prev.discharge),
			"gridImportKwh": round2(prev.grid), "hematKwh": round2(prev.hemat),
		},
		"daily":      daily,
		"weatherMix": weatherMix,
	}), nil
}

// GET /api/export?deviceId=&type=daily|readings&month=YYYY-MM
func exportCsvHandler(s *AppState, r *http.Request) (*Res, *ApiError) {
	user, e := requireAuth(s, r)
	if e != nil {
		return nil, e
	}
	q := r.URL.Query()
	deviceID := q.Get("deviceId")
	ctype := q.Get("type")
	if ctype == "" {
		ctype = "daily"
	}
	month := q.Get("month")
	if month == "" {
		month = repCurrentMonth()
	}
	if deviceID == "" {
		return nil, errBad("missing_deviceId")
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

	var csvOut string
	if ctype == "readings" {
		mStart, mEnd := repMonthBounds(month)
		startTs := mStart.Add(-7 * time.Hour)
		endTs := mEnd.Add(-7 * time.Hour)
		out := "waktu_wib,pv_w,beban_w,baterai_w,soc_pct,pln_w,suhu_c\n"
		rows, qerr := s.Pool.Query(ctx,
			"SELECT ts, pv_w, load_w, batt_w, soc, grid_w, temp_c FROM readings WHERE device_id = $1 AND ts >= $2 AND ts < $3 ORDER BY ts ASC LIMIT 10000",
			deviceID, startTs, endTs)
		if qerr != nil {
			return nil, errDB(qerr)
		}
		defer rows.Close()
		for rows.Next() {
			var ts time.Time
			var pvW, loadW, battW, soc, gridW, tempC float64
			if serr := rows.Scan(&ts, &pvW, &loadW, &battW, &soc, &gridW, &tempC); serr != nil {
				return nil, errDB(serr)
			}
			wib := ts.Add(7 * time.Hour).Format("2006-01-02 15:04")
			vals := []string{
				repCSVEscape(wib),
				repCSVEscape(repRustNum(jsRound(pvW))),
				repCSVEscape(repRustNum(jsRound(loadW))),
				repCSVEscape(repRustNum(jsRound(battW))),
				repCSVEscape(repF(soc)),
				repCSVEscape(repRustNum(jsRound(gridW))),
				repCSVEscape(repF(tempC)),
			}
			out += strings.Join(vals, ",") + "\n"
		}
		if err := rows.Err(); err != nil {
			return nil, errDB(err)
		}
		csvOut = out
	} else {
		mStart, mEnd := repMonthBounds(month)
		out := "hari,pv_kwh,beban_kwh,baterai_masuk_kwh,baterai_keluar_kwh,impor_pln_kwh,hemat_kwh,hemat_rp,cuaca,awan_pct\n"
		rows, qerr := s.Pool.Query(ctx,
			"SELECT to_char(day, 'YYYY-MM-DD'), pv_kwh, load_kwh, batt_charge_kwh, batt_discharge_kwh, grid_import_kwh, hemat_kwh, weather_condition, cloud_pct FROM daily_energy WHERE device_id = $1 AND day >= $2 AND day < $3 ORDER BY day ASC",
			deviceID, repDateStr(mStart), repDateStr(mEnd))
		if qerr != nil {
			return nil, errDB(qerr)
		}
		defer rows.Close()
		for rows.Next() {
			var d repDayRow
			if serr := rows.Scan(&d.day, &d.pvKwh, &d.loadKwh, &d.battChargeKwh, &d.battDischargeKwh, &d.gridImportKwh, &d.hematKwh, &d.weatherCondition, &d.cloudPct); serr != nil {
				return nil, errDB(serr)
			}
			vals := []string{
				repCSVEscape(d.day),
				repCSVEscape(repF(d.pvKwh)),
				repCSVEscape(repF(d.loadKwh)),
				repCSVEscape(repF(d.battChargeKwh)),
				repCSVEscape(repF(d.battDischargeKwh)),
				repCSVEscape(repF(d.gridImportKwh)),
				repCSVEscape(repF(d.hematKwh)),
				repCSVEscape(repRustNum(jsRound(d.hematKwh * user.RateRpPerKwh))),
				repCSVEscape(d.weatherCondition),
				repCSVEscape(repF(d.cloudPct)),
			}
			out += strings.Join(vals, ",") + "\n"
		}
		if err := rows.Err(); err != nil {
			return nil, errDB(err)
		}
		csvOut = out
	}

	serialPart := repLast8Serial(device)
	fname := fmt.Sprintf("polarbear_%s_%s_%s.csv", serialPart, ctype, month)
	return &Res{
		Status:      200,
		Body:        []byte(csvOut),
		ContentType: "text/csv; charset=utf-8",
		Header:      http.Header{"Content-Disposition": []string{fmt.Sprintf("attachment; filename=\"%s\"", fname)}},
	}, nil
}
