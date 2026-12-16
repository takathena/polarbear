// GET /api/devices + GET /api/dashboard — port dari devices.rs (F-9, F-10, DR-22/23/26).
package main

import (
	"math"
	"net/http"
	"sort"
	"strings"
	"time"

	"github.com/jackc/pgx/v5"
)

type devLatest struct {
	ts                     time.Time
	pvW, loadW, battW, soc float64
	gridW, tempC           float64
}

type devHourly struct {
	ts                         time.Time
	pvWh, loadWh, battChargeWh float64
	battDischargeWh, socAvg    float64
}

type devDailyRow struct {
	day                             string
	pvKwh, loadKwh, hematKwh        float64
	battChargeKwh, battDischargeKwh float64
	gridImportKwh                   float64
}

func devDailyObj(d devDailyRow) Obj {
	return Obj{
		"day": d.day, "pvKwh": round2(d.pvKwh), "loadKwh": round2(d.loadKwh), "hematKwh": round2(d.hematKwh),
		"battChargeKwh": round2(d.battChargeKwh), "battDischargeKwh": round2(d.battDischargeKwh), "gridImportKwh": round2(d.gridImportKwh),
	}
}

func devOwnerObj(d *DeviceFull) any {
	if d.Owner != nil {
		o := d.Owner
		return Obj{"id": o[0], "name": o[1], "email": o[2]}
	}
	return nil
}

func devStartOfJakartaDay(dayStr string) time.Time {
	t, err := parseDate(dayStr)
	if err != nil {
		t = time.Now().UTC()
	}
	return startOfJakartaDay(t)
}

func devPrevMonthStart(monthStart time.Time) time.Time {
	if monthStart.Month() == 1 {
		return time.Date(monthStart.Year()-1, 12, 1, 0, 0, 0, 0, time.UTC)
	}
	return time.Date(monthStart.Year(), monthStart.Month()-1, 1, 0, 0, 0, 0, time.UTC)
}

// GET /api/devices
func listDevicesHandler(s *AppState, r *http.Request) (*Res, *ApiError) {
	user, e := requireAuth(s, r)
	if e != nil {
		return nil, e
	}
	isAdmin := user.Role == "admin"
	ctx := r.Context()

	var rows pgx.Rows
	var err error
	if isAdmin {
		rows, err = s.Pool.Query(ctx, deviceSelect+"ORDER BY d.created_at ASC")
	} else {
		rows, err = s.Pool.Query(ctx, deviceSelect+"WHERE d.owner_user_id = $1 ORDER BY d.created_at ASC", user.ID)
	}
	if err != nil {
		return nil, errDB(err)
	}
	defer rows.Close()
	devices := []*DeviceFull{}
	for rows.Next() {
		d, serr := scanDeviceFull(rows)
		if serr != nil {
			return nil, errDB(serr)
		}
		devices = append(devices, d)
	}
	if err := rows.Err(); err != nil {
		return nil, errDB(err)
	}

	ids := make([]string, 0, len(devices))
	for _, d := range devices {
		ids = append(ids, d.ID)
	}
	latestMap := map[string]devLatest{}
	if len(ids) > 0 {
		lr, qerr := s.Pool.Query(ctx,
			"SELECT DISTINCT ON (device_id) device_id, ts, pv_w, load_w, batt_w, soc, grid_w, temp_c FROM readings WHERE device_id = ANY($1) ORDER BY device_id, ts DESC", ids)
		if qerr != nil {
			return nil, errDB(qerr)
		}
		defer lr.Close()
		for lr.Next() {
			var id string
			var l devLatest
			if serr := lr.Scan(&id, &l.ts, &l.pvW, &l.loadW, &l.battW, &l.soc, &l.gridW, &l.tempC); serr != nil {
				return nil, errDB(serr)
			}
			latestMap[id] = l
		}
		if err := lr.Err(); err != nil {
			return nil, errDB(err)
		}
	}

	now := time.Now().UTC()
	out := []any{}
	tokenMask := "pb_" + strings.Repeat("\u2022", 32)
	for _, d := range devices {
		// P1-10: client tetap melihat device miliknya walau expired (status di banner UI).
		l, hasLatest := latestMap[d.ID]
		online := hasLatest && now.Sub(l.ts) < 15*time.Minute
		var daysLeft any
		var subAny any
		if d.Subscription != nil {
			sub := d.Subscription
			dl := int64(math.Ceil(float64(sub.ExpiresAt.Sub(now).Milliseconds()) / 86400000.0))
			daysLeft = dl
			subAny = Obj{
				"plan": sub.Plan, "status": sub.Status,
				"startsAt": iso(sub.StartsAt), "expiresAt": iso(sub.ExpiresAt),
				"priceRp": sub.PriceRp, "daysLeft": daysLeft,
			}
		}
		status := "offline"
		if online {
			status = "online"
		}
		var lastSeen any
		if hasLatest {
			lastSeen = iso(l.ts)
		} else if d.LastSeenAt != nil {
			lastSeen = iso(*d.LastSeenAt)
		}
		var latestAny any
		if hasLatest {
			latestAny = latestJSON(l.ts, l.pvW, l.loadW, l.battW, l.soc, l.gridW, l.tempC)
		}
		out = append(out, Obj{
			"id": d.ID, "name": d.Name, "serial": d.Serial, "profileKey": d.ProfileKey,
			"tokenMask": tokenMask,
			"location":  d.Location, "lat": d.Lat, "lon": d.Lon, "imageUrl": d.ImageURL,
			"status":       status,
			"lastSeenAt":   lastSeen,
			"createdAt":    iso(d.CreatedAt),
			"owner":        devOwnerObj(d),
			"subscription": subAny,
			"latest":       latestAny,
		})
	}
	return resOk(Obj{"devices": out}), nil
}

// GET /api/dashboard?deviceId=
func dashboardHandler(s *AppState, r *http.Request) (*Res, *ApiError) {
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
	device := deviceVisibleTo(user, dev)
	if device == nil {
		return nil, errNotFound()
	}

	now := time.Now().UTC()
	todayStr := jakartaDayString(now)
	todayStart := devStartOfJakartaDay(todayStr)
	yesterdayDayStr := jakartaDayString(todayStart.Add(-24 * time.Hour))

	// 1) reading terbaru
	var latest *devLatest
	{
		var l devLatest
		err := s.Pool.QueryRow(ctx,
			"SELECT ts, pv_w, load_w, batt_w, soc, grid_w, temp_c FROM readings WHERE device_id = $1 ORDER BY ts DESC LIMIT 1", deviceID).
			Scan(&l.ts, &l.pvW, &l.loadW, &l.battW, &l.soc, &l.gridW, &l.tempC)
		if err == nil {
			latest = &l
		} else if err != pgx.ErrNoRows {
			return nil, errDB(err)
		}
	}

	// 2) penjumlahan reading hari ini (delta Wh)
	var t [5]float64
	if err := s.Pool.QueryRow(ctx,
		"SELECT COALESCE(SUM(pv_wh),0), COALESCE(SUM(load_wh),0), COALESCE(SUM(batt_charge_wh),0), COALESCE(SUM(batt_discharge_wh),0), COALESCE(SUM(grid_import_wh),0) FROM readings WHERE device_id = $1 AND ts >= $2",
		deviceID, todayStart).Scan(&t[0], &t[1], &t[2], &t[3], &t[4]); err != nil {
		return nil, errDB(err)
	}
	for i := range t {
		t[i] = t[i] / 1000.0 // -> kWh
	}
	todayHemat := math.Max(t[0]+t[3]-t[2], 0.0)

	// 3) daily rows
	var yesterdayDaily any
	{
		var y [3]float64
		err := s.Pool.QueryRow(ctx,
			"SELECT pv_kwh, load_kwh, hemat_kwh FROM daily_energy WHERE device_id = $1 AND day = $2", deviceID, yesterdayDayStr).
			Scan(&y[0], &y[1], &y[2])
		if err == nil {
			yesterdayDaily = Obj{"pvKwh": y[0], "loadKwh": y[1], "hematKwh": y[2]}
		} else if err != pgx.ErrNoRows {
			return nil, errDB(err)
		}
	}

	last7 := []float64{}
	{
		rows, qerr := s.Pool.Query(ctx, "SELECT hemat_kwh FROM daily_energy WHERE device_id = $1 ORDER BY day DESC LIMIT 7", deviceID)
		if qerr != nil {
			return nil, errDB(qerr)
		}
		defer rows.Close()
		for rows.Next() {
			var v float64
			if serr := rows.Scan(&v); serr != nil {
				return nil, errDB(serr)
			}
			last7 = append(last7, v)
		}
		if err := rows.Err(); err != nil {
			return nil, errDB(err)
		}
	}
	avg7dHemat := 0.0
	if len(last7) > 0 {
		sum := 0.0
		for _, v := range last7 {
			sum += v
		}
		avg7dHemat = sum / float64(len(last7))
	}

	_ = currentJakartaMonth(now)
	todayDate, _ := parseDate(todayStr)
	monthStart := time.Date(todayDate.Year(), todayDate.Month(), 1, 0, 0, 0, 0, time.UTC)
	monthStartStr := monthStart.Format("2006-01-02")
	monthHematKwh := 0.0
	{
		rows, qerr := s.Pool.Query(ctx,
			"SELECT hemat_kwh FROM daily_energy WHERE device_id = $1 AND day >= $2 AND day < ($2 + INTERVAL '1 month') ORDER BY day ASC", deviceID, monthStartStr)
		if qerr != nil {
			return nil, errDB(qerr)
		}
		defer rows.Close()
		for rows.Next() {
			var v float64
			if serr := rows.Scan(&v); serr != nil {
				return nil, errDB(serr)
			}
			monthHematKwh += v
		}
		if err := rows.Err(); err != nil {
			return nil, errDB(err)
		}
	}
	prevMonthStart := devPrevMonthStart(monthStart)
	monthPrevHematKwh := 0.0
	{
		rows, qerr := s.Pool.Query(ctx,
			"SELECT hemat_kwh FROM daily_energy WHERE device_id = $1 AND day >= $2 AND day < ($2 + INTERVAL '1 month')", deviceID, prevMonthStart.Format("2006-01-02"))
		if qerr != nil {
			return nil, errDB(qerr)
		}
		defer rows.Close()
		for rows.Next() {
			var v float64
			if serr := rows.Scan(&v); serr != nil {
				return nil, errDB(serr)
			}
			monthPrevHematKwh += v
		}
		if err := rows.Err(); err != nil {
			return nil, errDB(err)
		}
	}

	// 4) hourly 7 hari dari continuous aggregate TimescaleDB (real-time)
	hourly7d := []devHourly{}
	{
		rows, qerr := s.Pool.Query(ctx,
			"SELECT hour_ts, pv_wh, load_wh, batt_charge_wh, batt_discharge_wh, soc_avg FROM hourly_energy WHERE device_id = $1 AND hour_ts >= $2 ORDER BY hour_ts ASC",
			deviceID, now.Add(-7*24*time.Hour))
		if qerr != nil {
			return nil, errDB(qerr)
		}
		defer rows.Close()
		for rows.Next() {
			var h devHourly
			if serr := rows.Scan(&h.ts, &h.pvWh, &h.loadWh, &h.battChargeWh, &h.battDischargeWh, &h.socAvg); serr != nil {
				return nil, errDB(serr)
			}
			hourly7d = append(hourly7d, h)
		}
		if err := rows.Err(); err != nil {
			return nil, errDB(err)
		}
	}

	// 5) proyeksi akhir hari (F-10): pola porsi PV per jam-of-day 7 hari terakhir
	hourNow := jakartaHourF64(now)
	byHour := map[int]float64{}
	total7 := 0.0
	for _, h := range hourly7d {
		hh := h.ts.Add(7 * time.Hour).Hour()
		byHour[hh] += h.pvWh
		total7 += h.pvWh
	}
	harvestedByNow := 0.0
	for hh, wh := range byHour {
		if float64(hh) <= hourNow {
			harvestedByNow += wh
		}
	}
	var projHematKwh *float64
	if harvestedByNow > 0.0 && total7 > 0.0 {
		v := (todayHemat / (harvestedByNow / total7)) * 0.999
		if v < todayHemat {
			v = todayHemat
		}
		projHematKwh = &v
	}

	// 6) daily rows: 60 terakhir (median "jika cerah") + 30 terakhir (bar chart)
	clearDays := []float64{}
	{
		rows, qerr := s.Pool.Query(ctx,
			"SELECT to_char(day, 'YYYY-MM-DD'), hemat_kwh, weather_condition FROM daily_energy WHERE device_id = $1 ORDER BY day DESC LIMIT 60", deviceID)
		if qerr != nil {
			return nil, errDB(qerr)
		}
		defer rows.Close()
		for rows.Next() {
			var dayStr, cond string
			var hemat float64
			if serr := rows.Scan(&dayStr, &hemat, &cond); serr != nil {
				return nil, errDB(serr)
			}
			if cond == "clear" {
				clearDays = append(clearDays, hemat)
			}
		}
		if err := rows.Err(); err != nil {
			return nil, errDB(err)
		}
	}
	sort.Float64s(clearDays)
	var sunnyPotentialKwh *float64
	if len(clearDays) > 0 {
		v := clearDays[len(clearDays)/2]
		sunnyPotentialKwh = &v
	}

	// 7) series 24 jam
	type devSeries struct {
		ts                     time.Time
		pvW, loadW, battW, soc float64
	}
	series24h := []devSeries{}
	{
		rows, qerr := s.Pool.Query(ctx,
			"SELECT ts, pv_w, load_w, batt_w, soc FROM readings WHERE device_id = $1 AND ts >= $2 ORDER BY ts ASC", deviceID, now.Add(-24*time.Hour))
		if qerr != nil {
			return nil, errDB(qerr)
		}
		defer rows.Close()
		for rows.Next() {
			var sr devSeries
			if serr := rows.Scan(&sr.ts, &sr.pvW, &sr.loadW, &sr.battW, &sr.soc); serr != nil {
				return nil, errDB(serr)
			}
			series24h = append(series24h, sr)
		}
		if err := rows.Err(); err != nil {
			return nil, errDB(err)
		}
	}

	// 8) daily30 — satu query, 30 hari terakhir lalu dibalik jadi menaik (seperti v1)
	daily30Rows := []devDailyRow{}
	{
		rows, qerr := s.Pool.Query(ctx,
			"SELECT to_char(day, 'YYYY-MM-DD'), pv_kwh, load_kwh, hemat_kwh, batt_charge_kwh, batt_discharge_kwh, grid_import_kwh FROM daily_energy WHERE device_id = $1 ORDER BY day DESC LIMIT 30", deviceID)
		if qerr != nil {
			return nil, errDB(qerr)
		}
		defer rows.Close()
		for rows.Next() {
			var d devDailyRow
			if serr := rows.Scan(&d.day, &d.pvKwh, &d.loadKwh, &d.hematKwh, &d.battChargeKwh, &d.battDischargeKwh, &d.gridImportKwh); serr != nil {
				return nil, errDB(serr)
			}
			daily30Rows = append(daily30Rows, d)
		}
		if err := rows.Err(); err != nil {
			return nil, errDB(err)
		}
	}
	daily30 := []any{}
	for i := len(daily30Rows) - 1; i >= 0; i-- {
		daily30 = append(daily30, devDailyObj(daily30Rows[i]))
	}

	// 8b) dailyYear — 366 hari terakhir
	dailyYearRows := []devDailyRow{}
	{
		rows, qerr := s.Pool.Query(ctx,
			"SELECT to_char(day, 'YYYY-MM-DD'), pv_kwh, load_kwh, hemat_kwh, batt_charge_kwh, batt_discharge_kwh, grid_import_kwh FROM daily_energy WHERE device_id = $1 ORDER BY day DESC LIMIT 366", deviceID)
		if qerr != nil {
			return nil, errDB(qerr)
		}
		defer rows.Close()
		for rows.Next() {
			var d devDailyRow
			if serr := rows.Scan(&d.day, &d.pvKwh, &d.loadKwh, &d.hematKwh, &d.battChargeKwh, &d.battDischargeKwh, &d.gridImportKwh); serr != nil {
				return nil, errDB(serr)
			}
			dailyYearRows = append(dailyYearRows, d)
		}
		if err := rows.Err(); err != nil {
			return nil, errDB(err)
		}
	}
	dailyYear := []any{}
	for i := len(dailyYearRows) - 1; i >= 0; i-- {
		dailyYear = append(dailyYear, devDailyObj(dailyYearRows[i]))
	}

	// 9) cuaca per lokasi device (F-8)
	weather := []any{}
	weatherHourly := []any{}
	weatherTomorrowHourly := []any{}
	if device.Lat != nil && device.Lon != nil && device.LocKey != nil {
		lk := *device.LocKey
		rows, qerr := s.Pool.Query(ctx,
			"SELECT day, cloud_pct, condition, temp_min_c, temp_max_c, humidity, precip_mm, forecast FROM weather_days WHERE loc_key = $1 AND day >= $2 ORDER BY day ASC LIMIT 7", lk, todayStr)
		if qerr != nil {
			return nil, errDB(qerr)
		}
		for rows.Next() {
			var day string // weather_days.day TEXT "YYYY-MM-DD"
			var cloudPct, tempMin, tempMax, humidity, precip float64
			var cond string
			var forecast bool
			if serr := rows.Scan(&day, &cloudPct, &cond, &tempMin, &tempMax, &humidity, &precip, &forecast); serr != nil {
				rows.Close()
				return nil, errDB(serr)
			}
			weather = append(weather, Obj{
				"day": day, "cloudPct": cloudPct, "condition": cond,
				"tempMinC": tempMin, "tempMaxC": tempMax, "humidity": humidity,
				"precipMm": precip, "forecast": forecast,
			})
		}
		if err := rows.Err(); err != nil {
			rows.Close()
			return nil, errDB(err)
		}
		rows.Close()

		// Per jam: jam ini + 6 jam ke depan (strip cuaca dashboard).
		hrows, qerr := s.Pool.Query(ctx,
			"SELECT hour_ts, temp_c, cloud_pct, precip_mm, condition FROM weather_hourly WHERE loc_key = $1 AND hour_ts >= date_trunc('hour', now() AT TIME ZONE 'Asia/Jakarta') ORDER BY hour_ts ASC LIMIT 7", lk)
		if qerr != nil {
			return nil, errDB(qerr)
		}
		for hrows.Next() {
			var ts time.Time
			var tempC, cloudPct, precip float64
			var cond string
			if serr := hrows.Scan(&ts, &tempC, &cloudPct, &precip, &cond); serr != nil {
				hrows.Close()
				return nil, errDB(serr)
			}
			weatherHourly = append(weatherHourly, Obj{
				"ts":    ts.Format("2006-01-02T15:04:05"),
				"tempC": tempC, "cloudPct": cloudPct, "precipMm": precip, "condition": cond,
			})
		}
		if err := hrows.Err(); err != nil {
			hrows.Close()
			return nil, errDB(err)
		}
		hrows.Close()

		// Per jam 3 hari ke depan penuh: jam hujan/cerah akurat per hari.
		trows, qerr := s.Pool.Query(ctx,
			"SELECT hour_ts, temp_c, cloud_pct, precip_mm, condition FROM weather_hourly WHERE loc_key = $1 AND hour_ts >= ($2::date + 1)::timestamp AND hour_ts < ($2::date + 4)::timestamp ORDER BY hour_ts ASC LIMIT 72", lk, todayStr)
		if qerr != nil {
			return nil, errDB(qerr)
		}
		for trows.Next() {
			var ts time.Time
			var tempC, cloudPct, precip float64
			var cond string
			if serr := trows.Scan(&ts, &tempC, &cloudPct, &precip, &cond); serr != nil {
				trows.Close()
				return nil, errDB(serr)
			}
			weatherTomorrowHourly = append(weatherTomorrowHourly, Obj{
				"ts":    ts.Format("2006-01-02T15:04:05"),
				"tempC": tempC, "cloudPct": cloudPct, "precipMm": precip, "condition": cond,
			})
		}
		if err := trows.Err(); err != nil {
			trows.Close()
			return nil, errDB(err)
		}
		trows.Close()
	}

	// Potensi PV hari ini diskalakan mengikuti kondisi hari ini
	if len(weather) > 0 {
		cond, _ := weather[0].(Obj)["condition"].(string)
		factor := 1.0
		switch cond {
		case "clear":
			factor = 1.0
		case "partly":
			factor = 0.75
		case "cloudy":
			factor = 0.45
		case "rain":
			factor = 0.25
		}
		if sunnyPotentialKwh != nil {
			v := *sunnyPotentialKwh * factor
			sunnyPotentialKwh = &v
		}
	}

	// 10) pending commands
	type devPending struct {
		id, label  string
		reg, value int32
	}
	pending := []devPending{}
	{
		rows, qerr := s.Pool.Query(ctx, "SELECT id, reg, value, label FROM commands WHERE device_id = $1 AND status = 'pending'", deviceID)
		if qerr != nil {
			return nil, errDB(qerr)
		}
		defer rows.Close()
		for rows.Next() {
			var c devPending
			if serr := rows.Scan(&c.id, &c.reg, &c.value, &c.label); serr != nil {
				return nil, errDB(serr)
			}
			pending = append(pending, c)
		}
		if err := rows.Err(); err != nil {
			return nil, errDB(err)
		}
	}

	// bentuk respons
	var latestAny any
	if latest != nil {
		latestAny = latestJSON(latest.ts, latest.pvW, latest.loadW, latest.battW, latest.soc, latest.gridW, latest.tempC)
	}
	var lastSeenAny any
	if device.LastSeenAt != nil {
		lastSeenAny = iso(*device.LastSeenAt)
	}
	var projAny any
	if projHematKwh != nil {
		projAny = round2(*projHematKwh)
	}
	var sunnyAny any
	if sunnyPotentialKwh != nil {
		sunnyAny = round2(*sunnyPotentialKwh)
	}
	seriesOut := []any{}
	for _, sr := range series24h {
		seriesOut = append(seriesOut, Obj{
			"ts": iso(sr.ts), "pvW": sr.pvW, "loadW": sr.loadW, "battW": sr.battW, "soc": sr.soc,
		})
	}
	hourlyOut := []any{}
	for _, h := range hourly7d {
		hourlyOut = append(hourlyOut, Obj{
			"hourTs": iso(h.ts),
			"pvWh":   round2(h.pvWh), "loadWh": round2(h.loadWh),
			"hematWh":   round2(math.Max(h.pvWh+h.battChargeWh-h.loadWh, 0.0)),
			"battNetWh": round2(h.battChargeWh - h.loadWh),
			"socAvg":    round2(h.socAvg),
		})
	}
	pendingOut := []any{}
	for _, c := range pending {
		pendingOut = append(pendingOut, Obj{
			"id": c.id, "reg": c.reg, "value": c.value, "label": c.label,
		})
	}
	spark := []any{}
	start := 0
	if len(hourly7d) > 24 {
		start = len(hourly7d) - 24
	}
	for _, h := range hourly7d[start:] {
		spark = append(spark, round2(h.pvWh))
	}

	rate := user.RateRpPerKwh
	return resOk(Obj{
		"device": Obj{
			"id": device.ID, "name": device.Name, "serial": device.Serial, "profileKey": device.ProfileKey,
			"location": device.Location, "lat": device.Lat, "lon": device.Lon, "imageUrl": device.ImageURL, "status": device.Status,
			"lastSeenAt":   lastSeenAny,
			"createdAt":    iso(device.CreatedAt),
			"owner":        devOwnerObj(device),
			"subscription": subJSON(device),
			"latest":       latestAny,
		},
		"rate": rate,
		"now":  latestAny,
		"today": Obj{
			"pvKwh": round2(t[0]), "loadKwh": round2(t[1]),
			"battChargeKwh": round2(t[2]), "battDischargeKwh": round2(t[3]),
			"gridImportKwh": round2(t[4]), "hematKwh": round2(todayHemat),
		},
		"yesterday":             yesterdayDaily,
		"avg7dHemat":            round2(avg7dHemat),
		"monthHematKwh":         round2(monthHematKwh),
		"monthPrevHematKwh":     round2(monthPrevHematKwh),
		"projHematKwh":          projAny,
		"sunnyPotentialKwh":     sunnyAny,
		"series24h":             seriesOut,
		"hourly7d":              hourlyOut,
		"daily30":               daily30,
		"dailyYear":             dailyYear,
		"weather":               weather,
		"weatherHourly":         weatherHourly,
		"weatherTomorrowHourly": weatherTomorrowHourly,
		"weatherAheadHourly":    weatherTomorrowHourly,
		"pendingCommands":       pendingOut,
		"spark":                 spark,
	}), nil
}
