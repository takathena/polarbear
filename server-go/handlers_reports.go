// GET /api/reports + GET /api/export — port dari reports.rs (DR-21, F-9/F-10).
package main

import (
	"fmt"
	"net/http"
	"sort"
	"strings"
	"time"
)

type repDayRow struct {
	pvKwh, loadKwh, battChargeKwh, battDischargeKwh float64
	gridImportKwh, hematKwh                         float64
	day, weatherCondition                           string
	cloudPct                                        float64
}

func repDateStr(t time.Time) string { return t.Format("2006-01-02") }

func repF(v float64) string { return fmtF64Float(round2(v)) }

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
		month = currentJakartaMonth(time.Now().UTC())
	}
	rate := user.RateRpPerKwh

	months := []string{}
	{
		rows, qerr := s.Pool.Query(ctx, "SELECT DISTINCT to_char(day, 'YYYY-MM') FROM daily_energy WHERE device_id = $1 ORDER BY 1 DESC", deviceID)
		if qerr != nil {
			return nil, errDB(qerr)
		}
		for rows.Next() {
			var m string
			if serr := rows.Scan(&m); serr != nil {
				rows.Close()
				return nil, errDB(serr)
			}
			months = append(months, m)
		}
		rows.Close()
		if err := rows.Err(); err != nil {
			return nil, errDB(err)
		}
	}

	mStart, mEnd := monthBounds(month)
	monthRows := []repDayRow{}
	{
		rows, qerr := s.Pool.Query(ctx,
			"SELECT pv_kwh, load_kwh, batt_charge_kwh, batt_discharge_kwh, grid_import_kwh, hemat_kwh, to_char(day, 'YYYY-MM-DD'), weather_condition, cloud_pct FROM daily_energy WHERE device_id = $1 AND day >= $2 AND day < $3 ORDER BY day ASC",
			deviceID, repDateStr(mStart), repDateStr(mEnd))
		if qerr != nil {
			return nil, errDB(qerr)
		}
		for rows.Next() {
			var d repDayRow
			if serr := rows.Scan(&d.pvKwh, &d.loadKwh, &d.battChargeKwh, &d.battDischargeKwh, &d.gridImportKwh, &d.hematKwh, &d.day, &d.weatherCondition, &d.cloudPct); serr != nil {
				rows.Close()
				return nil, errDB(serr)
			}
			monthRows = append(monthRows, d)
		}
		rows.Close()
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
		for rows.Next() {
			var day string
			var cnt int64
			if serr := rows.Scan(&day, &cnt); serr != nil {
				rows.Close()
				return nil, errDB(serr)
			}
			reqMap[day] = cnt
		}
		rows.Close()
		if err := rows.Err(); err != nil {
			return nil, errDB(err)
		}
	}

	pStart, pEnd := monthBounds(prevMonthStr(month))
	type repSums struct{ pv, load, charge, discharge, grid, hemat float64 }
	var prev repSums
	if err := s.Pool.QueryRow(ctx,
		"SELECT COALESCE(SUM(pv_kwh),0), COALESCE(SUM(load_kwh),0), COALESCE(SUM(batt_charge_kwh),0), COALESCE(SUM(batt_discharge_kwh),0), COALESCE(SUM(grid_import_kwh),0), COALESCE(SUM(hemat_kwh),0) FROM daily_energy WHERE device_id = $1 AND day >= $2 AND day < $3",
		deviceID, repDateStr(pStart), repDateStr(pEnd)).
		Scan(&prev.pv, &prev.load, &prev.charge, &prev.discharge, &prev.grid, &prev.hemat); err != nil {
		return nil, errDB(err)
	}

	var totals repSums
	condCounts := map[string]int{}
	for _, d := range monthRows {
		totals.pv += d.pvKwh
		totals.load += d.loadKwh
		totals.charge += d.battChargeKwh
		totals.discharge += d.battDischargeKwh
		totals.grid += d.gridImportKwh
		totals.hemat += d.hematKwh
		condCounts[d.weatherCondition]++
	}

	conditions := make([]string, 0, len(condCounts))
	for c := range condCounts {
		conditions = append(conditions, c)
	}
	sort.Strings(conditions)
	weatherMix := make([]any, 0, len(conditions))
	for _, c := range conditions {
		weatherMix = append(weatherMix, Obj{"condition": c, "days": condCounts[c]})
	}

	daily := make([]any, 0, len(monthRows))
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
		month = currentJakartaMonth(time.Now().UTC())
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

	mStart, mEnd := monthBounds(month)
	var out strings.Builder
	if ctype == "readings" {
		startTs := mStart.Add(-7 * time.Hour)
		endTs := mEnd.Add(-7 * time.Hour)
		out.WriteString("waktu_wib,pv_w,beban_w,baterai_w,soc_pct,pln_w,suhu_c\n")
		rows, qerr := s.Pool.Query(ctx,
			"SELECT ts, pv_w, load_w, batt_w, soc, grid_w, temp_c FROM readings WHERE device_id = $1 AND ts >= $2 AND ts < $3 ORDER BY ts ASC LIMIT 10000",
			deviceID, startTs, endTs)
		if qerr != nil {
			return nil, errDB(qerr)
		}
		for rows.Next() {
			var ts time.Time
			var pvW, loadW, battW, soc, gridW, tempC float64
			if serr := rows.Scan(&ts, &pvW, &loadW, &battW, &soc, &gridW, &tempC); serr != nil {
				rows.Close()
				return nil, errDB(serr)
			}
			wib := ts.Add(7 * time.Hour).Format("2006-01-02 15:04")
			vals := []string{
				repCSVEscape(wib),
				repCSVEscape(fmtF64Float(jsRound(pvW))),
				repCSVEscape(fmtF64Float(jsRound(loadW))),
				repCSVEscape(fmtF64Float(jsRound(battW))),
				repCSVEscape(repF(soc)),
				repCSVEscape(fmtF64Float(jsRound(gridW))),
				repCSVEscape(repF(tempC)),
			}
			out.WriteString(strings.Join(vals, ","))
			out.WriteByte('\n')
		}
		rows.Close()
		if err := rows.Err(); err != nil {
			return nil, errDB(err)
		}
	} else {
		out.WriteString("hari,pv_kwh,beban_kwh,baterai_masuk_kwh,baterai_keluar_kwh,impor_pln_kwh,hemat_kwh,hemat_rp,cuaca,awan_pct\n")
		rows, qerr := s.Pool.Query(ctx,
			"SELECT to_char(day, 'YYYY-MM-DD'), pv_kwh, load_kwh, batt_charge_kwh, batt_discharge_kwh, grid_import_kwh, hemat_kwh, weather_condition, cloud_pct FROM daily_energy WHERE device_id = $1 AND day >= $2 AND day < $3 ORDER BY day ASC",
			deviceID, repDateStr(mStart), repDateStr(mEnd))
		if qerr != nil {
			return nil, errDB(qerr)
		}
		for rows.Next() {
			var d repDayRow
			if serr := rows.Scan(&d.day, &d.pvKwh, &d.loadKwh, &d.battChargeKwh, &d.battDischargeKwh, &d.gridImportKwh, &d.hematKwh, &d.weatherCondition, &d.cloudPct); serr != nil {
				rows.Close()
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
				repCSVEscape(fmtF64Float(jsRound(d.hematKwh * user.RateRpPerKwh))),
				repCSVEscape(d.weatherCondition),
				repCSVEscape(repF(d.cloudPct)),
			}
			out.WriteString(strings.Join(vals, ","))
			out.WriteByte('\n')
		}
		rows.Close()
		if err := rows.Err(); err != nil {
			return nil, errDB(err)
		}
	}

	serialPart := repLast8Serial(device)
	fname := fmt.Sprintf("polarbear_%s_%s_%s.csv", serialPart, ctype, month)
	return &Res{
		Status:      200,
		Body:        []byte(out.String()),
		ContentType: "text/csv; charset=utf-8",
		Header:      http.Header{"Content-Disposition": []string{fmt.Sprintf("attachment; filename=\"%s\"", fname)}},
	}, nil
}
