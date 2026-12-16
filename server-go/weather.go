// Cuaca: BMKG untuk lokasi Indonesia (kode adm4 terdekat dari adm4.csv), Open-Meteo di luar itu.
// Tanpa API key; cache per locKey + hari di tabel weather_days.
// Port 1:1 dari server/src/weather.rs.
//
// adm4.csv (2.5MB, 82rb baris) is not embedded: this port searches runtime
// paths ("adm4.csv", next to the executable, server/src/adm4.csv relative to
// cwd/executable). If none exists, BMKG lookup fails and refreshWeather
// falls back to Open-Meteo — same failure path as Rust when BMKG errors.
package main

import (
	"bufio"
	"context"
	"encoding/json"
	"fmt"
	"math"
	"net/http"
	"os"
	"path/filepath"
	"sort"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/jackc/pgx/v5/pgxpool"
)

// / Kode cuaca WMO Open-Meteo → kondisi tampilan. Hujan ya hujan, berawan ya berawan:
// / klasifikasi langsung dari model, bukan tebakan ambang cloud-cover.
func wmoCondition(code float64) (string, bool) {
	switch int64(code) { // Rust `code as i32` truncates toward zero
	case 0, 1:
		return "clear", true
	case 2:
		return "partly", true
	case 3, 45, 48:
		return "cloudy", true
	case 71, 72, 73, 74, 75, 76, 77, 85, 86:
		return "cloudy", true // salju (di luar ID) → tampil berawan
	}
	c := int64(code)
	if (c >= 51 && c <= 57) || (c >= 61 && c <= 67) || (c >= 80 && c <= 82) || (c >= 95 && c <= 99) {
		return "rain", true
	}
	return "", false
}

func conditionOf(cloud, precip, clearMax, overcastMin float64) string {
	if cloud > overcastMin && precip >= 1.0 {
		return "rain"
	}
	if cloud < clearMax {
		return "clear"
	}
	if cloud < (clearMax+overcastMin)/2.0+10.0 {
		return "partly"
	}
	return "cloudy"
}

// / Kode cuaca BMKG -> label tampilan; kode tak dikenal jatuh ke kata kunci deskripsi BMKG.
func bmkgCondition(code int, desc string) string {
	switch code {
	case 0, 1:
		return "clear"
	case 2:
		return "partly"
	case 3, 4, 5, 10, 45:
		return "cloudy"
	case 60, 61, 63, 80, 95, 97:
		return "rain"
	}
	if strings.Contains(desc, "Hujan") || strings.Contains(desc, "Petir") {
		return "rain"
	} else if strings.Contains(desc, "Cerah Berawan") {
		return "partly"
	} else if strings.Contains(desc, "Cerah") {
		return "clear"
	}
	return "cloudy"
}

func wxInIndonesia(lat, lon float64) bool {
	return lat >= -11.0 && lat <= 6.0 && lon >= 95.0 && lon <= 141.0
}

// ---- adm4 nearest (linear scan over 82k points, like Rust) ----

type wxAdm4Point struct {
	code string
	lat  float64
	lon  float64
}

var (
	wxAdm4Once sync.Once
	wxAdm4Pts  []wxAdm4Point
)

func wxLoadAdm4() []wxAdm4Point {
	candidates := []string{"adm4.csv", "server/src/adm4.csv", "../server/src/adm4.csv"}
	if exe, err := os.Executable(); err == nil {
		dir := filepath.Dir(exe)
		candidates = append(candidates,
			filepath.Join(dir, "adm4.csv"),
			filepath.Join(dir, "..", "server", "src", "adm4.csv"))
	}
	for _, path := range candidates {
		f, err := os.Open(path)
		if err != nil {
			continue
		}
		var pts []wxAdm4Point
		sc := bufio.NewScanner(f)
		sc.Buffer(make([]byte, 64*1024), 1024*1024)
		for sc.Scan() {
			parts := strings.SplitN(sc.Text(), ",", 3)
			if len(parts) < 3 {
				continue
			}
			lat, err1 := strconv.ParseFloat(strings.TrimSpace(parts[1]), 64)
			lon, err2 := strconv.ParseFloat(strings.TrimSpace(parts[2]), 64)
			if err1 != nil || err2 != nil {
				continue
			}
			pts = append(pts, wxAdm4Point{code: parts[0], lat: lat, lon: lon})
		}
		f.Close()
		if len(pts) > 0 {
			return pts
		} // empty/unreadable candidate: try the next path
	}
	return nil
}

func wxNearestAdm4(lat, lon float64) (string, bool) {
	wxAdm4Once.Do(func() { wxAdm4Pts = wxLoadAdm4() })
	if len(wxAdm4Pts) == 0 {
		return "", false
	}
	cosLat := math.Cos(lat * math.Pi / 180.0)
	best := 0
	bestDist := math.Inf(1)
	for i, p := range wxAdm4Pts {
		dx := p.lat - lat
		dy := (p.lon - lon) * cosLat
		d := dx*dx + dy*dy
		if d <= bestDist { // Rust min_by: last wins on ties
			bestDist = d
			best = i
		}
	}
	return wxAdm4Pts[best].code, true
}

// ---- HTTP / JSON helpers ----

func wxGetJSON(ctx context.Context, s *AppState, url string) (Obj, bool) {
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, url, nil)
	if err != nil {
		return nil, false
	}
	resp, err := s.HTTP.Do(req)
	if err != nil {
		return nil, false
	}
	defer resp.Body.Close()
	if resp.StatusCode < 200 || resp.StatusCode > 299 {
		return nil, false
	}
	var v Obj
	if err := json.NewDecoder(resp.Body).Decode(&v); err != nil {
		return nil, false
	}
	if v == nil {
		v = Obj{}
	}
	return v, true
}

func wxArr(v any) []any {
	if a, ok := v.([]any); ok {
		return a
	}
	return nil
}

func wxObjOf(v any) Obj {
	if o, ok := v.(Obj); ok {
		return o
	}
	return nil
}

// wxF64Slice mirrors Rust `arr.iter().map(|x| x.as_f64().unwrap_or(0.0))`.
func wxF64Slice(v any) []float64 {
	a := wxArr(v)
	out := make([]float64, len(a))
	for i, x := range a {
		if f, ok := x.(float64); ok {
			out[i] = f
		}
	}
	return out
}

func wxAtF64(a []float64, i int, def float64) float64 {
	if i < len(a) {
		return a[i]
	}
	return def
}

func wxF64Or0(v any) float64 {
	if f, ok := v.(float64); ok {
		return f
	}
	return 0
}

func wxThresholds(ctx context.Context, pool *pgxpool.Pool) (float64, float64) {
	var row *string
	err := pool.QueryRow(ctx, "SELECT value FROM app_settings WHERE key = 'weather_thresholds'").Scan(&row)
	if err != nil || row == nil {
		return 30.0, 70.0
	}
	var v struct {
		ClearMaxPct *float64 `json:"clearMaxPct"`
		RainMinPct  *float64 `json:"rainMinPct"`
	}
	if err := json.Unmarshal([]byte(*row), &v); err != nil {
		return 30.0, 70.0
	}
	clearMax, rainMin := 30.0, 70.0
	if v.ClearMaxPct != nil {
		clearMax = *v.ClearMaxPct
	}
	if v.RainMinPct != nil {
		rainMin = *v.RainMinPct
	}
	return clearMax, rainMin
}

const wxWeatherDaysUpsert = "INSERT INTO weather_days (id, loc_key, day, cloud_pct, condition, temp_min_c, temp_max_c, humidity, wind_kph, precip_mm, forecast, updated_at) " +
	"VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,now()) " +
	"ON CONFLICT (loc_key, day) DO UPDATE SET " +
	"cloud_pct = EXCLUDED.cloud_pct, condition = EXCLUDED.condition, " +
	"temp_min_c = EXCLUDED.temp_min_c, temp_max_c = EXCLUDED.temp_max_c, " +
	"humidity = EXCLUDED.humidity, wind_kph = EXCLUDED.wind_kph, " +
	"precip_mm = EXCLUDED.precip_mm, forecast = EXCLUDED.forecast, updated_at = now()"

const wxWeatherHourlyUpsert = "INSERT INTO weather_hourly (loc_key, hour_ts, temp_c, cloud_pct, precip_mm, condition, updated_at) " +
	"VALUES ($1,$2::timestamp,$3,$4,$5,$6,now()) " +
	"ON CONFLICT (loc_key, hour_ts) DO UPDATE SET " +
	"temp_c = EXCLUDED.temp_c, cloud_pct = EXCLUDED.cloud_pct, " +
	"precip_mm = EXCLUDED.precip_mm, condition = EXCLUDED.condition, updated_at = now()"

const wxHourlyCleanup = "DELETE FROM weather_hourly WHERE loc_key = $1 AND hour_ts < (now() AT TIME ZONE 'Asia/Jakarta') - interval '1 day'"

// / Ambil & simpan prakiraan (plus 1 hari terakhir sebagai "recorded") untuk satu lokasi.
// / Gagal → false; pemanggil memakai data lama (dashboard tidak error).
func refreshWeather(s *AppState, locKeyStr string) bool {
	ctx := context.Background()
	parts := strings.Split(locKeyStr, ",")
	if len(parts) != 2 {
		return false
	}
	lat, err := strconv.ParseFloat(parts[0], 64)
	if err != nil {
		return false
	}
	lon, err := strconv.ParseFloat(parts[1], 64)
	if err != nil {
		return false
	}
	// Indonesia pakai BMKG; gagal -> lanjut Open-Meteo di bawah (data lama tetap dipakai pemanggil).
	if wxInIndonesia(lat, lon) && wxRefreshBmkg(ctx, s, locKeyStr, lat, lon) {
		return true
	}

	clearMax, overcastMin := wxThresholds(ctx, s.Pool)

	url := fmt.Sprintf("https://api.open-meteo.com/v1/forecast?latitude=%v&longitude=%v&daily=weather_code,temperature_2m_max,temperature_2m_min,cloud_cover_mean,precipitation_sum,wind_speed_10m_max,relative_humidity_2m_mean&hourly=temperature_2m,cloud_cover,precipitation,weather_code&past_days=1&forecast_days=7&timezone=auto", lat, lon)
	data, ok := wxGetJSON(ctx, s, url)
	if !ok {
		return false
	}

	daily := wxObjOf(data["daily"])
	if daily == nil {
		return false
	}
	timeArr := wxArr(daily["time"])
	if len(timeArr) == 0 {
		return false
	}
	tmax := wxF64Slice(daily["temperature_2m_max"])
	tmin := wxF64Slice(daily["temperature_2m_min"])
	cloud := wxF64Slice(daily["cloud_cover_mean"])
	precip := wxF64Slice(daily["precipitation_sum"])
	wind := wxF64Slice(daily["wind_speed_10m_max"])
	hum := wxF64Slice(daily["relative_humidity_2m_mean"])
	wcode := wxF64Slice(daily["weather_code"])

	todayStr := todayWIBString(time.Now().UTC())
	for i, t := range timeArr {
		day, ok := t.(string)
		if !ok {
			continue
		}
		c := wxAtF64(cloud, i, 50.0)
		p := wxAtF64(precip, i, 0.0)
		cond, known := wmoCondition(wxAtF64(wcode, i, -1.0))
		if !known {
			cond = conditionOf(c, p, clearMax, overcastMin)
		}
		_, _ = s.Pool.Exec(ctx, wxWeatherDaysUpsert, genID(), locKeyStr, day,
			jsRound(c), cond,
			jsRound(wxAtF64(tmin, i, 0.0)*10.0)/10.0,
			jsRound(wxAtF64(tmax, i, 0.0)*10.0)/10.0,
			jsRound(wxAtF64(hum, i, 70.0)),
			jsRound(wxAtF64(wind, i, 0.0)*10.0)/10.0,
			p,
			day > todayStr)
	}

	// Per jam: strip "6 jam ke depan" dashboard. ponytail: hujan per jam pakai
	// ambang 0.2 mm/jam (bukan 1 mm/hari di condition_of); upgrade bila perlu presisi.
	if _, present := data["hourly"]; present {
		hourly := wxObjOf(data["hourly"])
		if hourly == nil {
			hourly = Obj{}
		}
		htime := wxArr(hourly["time"])
		htemp := wxF64Slice(hourly["temperature_2m"])
		hcloud := wxF64Slice(hourly["cloud_cover"])
		hprecip := wxF64Slice(hourly["precipitation"])
		hwcode := wxF64Slice(hourly["weather_code"])
		for i, t := range htime {
			ts, ok := t.(string)
			if !ok {
				continue
			}
			c := wxAtF64(hcloud, i, 50.0)
			p := wxAtF64(hprecip, i, 0.0)
			cond, known := wmoCondition(wxAtF64(hwcode, i, -1.0))
			if !known {
				switch {
				case p >= 0.2 && c > overcastMin:
					cond = "rain"
				case c < clearMax:
					cond = "clear"
				case c < (clearMax+overcastMin)/2.0+10.0:
					cond = "partly"
				default:
					cond = "cloudy"
				}
			}
			_, _ = s.Pool.Exec(ctx, wxWeatherHourlyUpsert, locKeyStr, ts,
				jsRound(wxAtF64(htemp, i, 0.0)*10.0)/10.0,
				jsRound(c), p, cond)
		}
		_, _ = s.Pool.Exec(ctx, wxHourlyCleanup, locKeyStr)
	}
	return true
}

type wxBmkgStep struct {
	ts   time.Time
	t    float64
	tcc  float64
	tp   float64
	hu   float64
	ws   float64
	cond string
}

func wxTruncHours(d time.Duration) float64 { return float64(int64(d / time.Hour)) }

// / Cuaca Indonesia dari API publik BMKG (prakiraan-cuaca?adm4=...): langkah per 3 jam,
// / diinterpolasi jadi per jam untuk strip dashboard; harian diagregasi per tanggal lokal.
func wxRefreshBmkg(ctx context.Context, s *AppState, locKeyStr string, lat, lon float64) bool {
	code, found := wxNearestAdm4(lat, lon)
	if !found {
		return false
	}
	url := fmt.Sprintf("https://api.bmkg.go.id/publik/prakiraan-cuaca?adm4=%s", code)
	data, ok := wxGetJSON(ctx, s, url)
	if !ok {
		return false
	}
	var steps []wxBmkgStep
	for _, day := range wxArr(data["data"]) {
		for _, g := range wxArr(wxObjOf(day)["cuaca"]) {
			for _, sv := range wxArr(g) {
				st := wxObjOf(sv)
				if st == nil {
					continue
				}
				dt, _ := st["local_datetime"].(string)
				ts, err := time.Parse("2006-01-02 15:04:05", dt)
				if err != nil {
					continue
				}
				desc, _ := st["weather_desc"].(string)
				steps = append(steps, wxBmkgStep{
					ts:   ts,
					t:    wxF64Or0(st["t"]),
					tcc:  wxF64Or0(st["tcc"]),
					tp:   wxF64Or0(st["tp"]),
					hu:   wxF64Or0(st["hu"]),
					ws:   wxF64Or0(st["ws"]),
					cond: bmkgCondition(int(wxF64Or0(st["weather"])), desc),
				})
			}
		}
	}
	if len(steps) == 0 {
		return false
	}
	sort.SliceStable(steps, func(i, j int) bool { return steps[i].ts.Before(steps[j].ts) })
	// dedup_by_key(ts): keep first of each consecutive run (Rust keeps first).
	deduped := steps[:1]
	for _, st := range steps[1:] {
		if !st.ts.Equal(deduped[len(deduped)-1].ts) {
			deduped = append(deduped, st)
		}
	}
	steps = deduped

	todayStr := todayWIBString(time.Now().UTC())
	byDay := map[string][]*wxBmkgStep{}
	var dayKeys []string
	for i := range steps {
		key := steps[i].ts.Format("2006-01-02")
		if _, seen := byDay[key]; !seen {
			dayKeys = append(dayKeys, key)
		}
		byDay[key] = append(byDay[key], &steps[i])
	}
	sort.Strings(dayKeys) // BTreeMap order
	for _, day := range dayKeys {
		ss := byDay[day]
		n := float64(len(ss))
		tmin, tmax := math.Inf(1), math.Inf(-1)
		var cloudSum, precip, humSum, windMax float64
		for _, st := range ss {
			tmin = math.Min(tmin, st.t)
			tmax = math.Max(tmax, st.t)
			cloudSum += st.tcc
			precip += st.tp
			humSum += st.hu
			windMax = math.Max(windMax, st.ws)
		}
		cloud := cloudSum / n
		hum := humSum / n
		wind := windMax * 3.6
		// Dominan; seri dimenangkan kondisi lebih berat (urutan menaik + >=).
		cond, best := "clear", 0
		for _, c := range []string{"clear", "partly", "cloudy", "rain"} {
			cnt := 0
			for _, st := range ss {
				if st.cond == c {
					cnt++
				}
			}
			if cnt >= best {
				best = cnt
				cond = c
			}
		}
		_, _ = s.Pool.Exec(ctx, wxWeatherDaysUpsert, genID(), locKeyStr, day,
			jsRound(cloud), cond, tmin, tmax,
			jsRound(hum), jsRound(wind*10.0)/10.0, precip, day > todayStr)
	}

	// Per jam: BMKG datang per 3 jam, suhu diinterpolasi linear antar langkah.
	cur := steps[0].ts
	last := steps[len(steps)-1].ts
	for !cur.After(last) {
		i := 0
		for j := len(steps) - 1; j >= 0; j-- { // rposition(|s| s.ts <= cur)
			if !steps[j].ts.After(cur) {
				i = j
				break
			}
		}
		temp := steps[i].t
		if i+1 < len(steps) {
			a, b := steps[i], steps[i+1]
			span := wxTruncHours(b.ts.Sub(a.ts))
			frac := 0.0
			if span > 0 {
				frac = wxTruncHours(cur.Sub(a.ts)) / span
			}
			temp = a.t + (b.t-a.t)*frac
		}
		st := steps[i]
		_, _ = s.Pool.Exec(ctx, wxWeatherHourlyUpsert, locKeyStr, cur.Format("2006-01-02 15:04:05"),
			jsRound(temp*10.0)/10.0, jsRound(st.tcc), st.tp, st.cond)
		cur = cur.Add(time.Hour)
	}
	_, _ = s.Pool.Exec(ctx, wxHourlyCleanup, locKeyStr)
	// Langkah BMKG hanya dari jam berjalan ke depan, jadi agregat harian hari ini
	// bisa melewatkan suhu pagi. Gabung min/maks hari ini dari baris per jam yang sudah ada.
	_, _ = s.Pool.Exec(ctx,
		"UPDATE weather_days wd SET temp_min_c = h.hmn, temp_max_c = h.hmx FROM (SELECT min(temp_c) AS hmn, max(temp_c) AS hmx FROM weather_hourly WHERE loc_key = $1 AND hour_ts::date = $2::date) h WHERE wd.loc_key = $1 AND wd.day = $2 AND h.hmn IS NOT NULL",
		locKeyStr, todayStr)
	return true
}

// / Refresh semua lokasi unik milik device dengan koordinat (job per jam).
func refreshAllWeather(s *AppState) int {
	ctx := context.Background()
	rows, err := s.Pool.Query(ctx, "SELECT lat, lon FROM devices WHERE lat IS NOT NULL AND lon IS NOT NULL")
	if err != nil {
		return 0
	}
	defer rows.Close()
	var keys []string
	for rows.Next() {
		var lat, lon *float64
		if err := rows.Scan(&lat, &lon); err != nil {
			continue
		}
		if lat != nil && lon != nil {
			keys = append(keys, locKey(*lat, *lon))
		}
	}
	if rows.Err() != nil {
		return 0
	}
	rows.Close() // Rust fetch_all releases the connection before refreshing
	sort.Strings(keys)
	deduped := keys[:0]
	for i, k := range keys {
		if i == 0 || k != keys[i-1] {
			deduped = append(deduped, k)
		}
	}
	keys = deduped
	ok := 0
	for _, k := range keys {
		if refreshWeather(s, k) {
			ok++
		}
	}
	return ok
}

// / Geocoding Open-Meteo untuk pencarian kota (GET /api/geocode).
func geocode(s *AppState, q string) Obj {
	empty := Obj{"results": []any{}}
	url := fmt.Sprintf("https://geocoding-api.open-meteo.com/v1/search?name=%s&count=6&language=id&format=json", wxUrlencodingLite(q))
	data, ok := wxGetJSON(context.Background(), s, url)
	if !ok {
		return empty
	}
	results := []any{}
	for _, xv := range wxArr(data["results"]) {
		x := wxObjOf(xv)
		if x == nil {
			x = Obj{} // Rust Value::get on non-object → nulls + empty label
		}
		var parts []string
		for _, key := range []string{"name", "admin1", "country"} {
			if v, ok := x[key].(string); ok {
				parts = append(parts, v)
			}
		}
		results = append(results, Obj{
			"id":    x["id"],
			"name":  x["name"],
			"lat":   x["latitude"],
			"lon":   x["longitude"],
			"label": strings.Join(parts, ", "),
		})
	}
	return Obj{"results": results}
}

// / Percent-encoding minimal untuk query geocode (tanpa dependensi tambahan).
func wxUrlencodingLite(s string) string {
	var out strings.Builder
	for i := 0; i < len(s); i++ {
		b := s[i]
		switch {
		case b >= 'A' && b <= 'Z', b >= 'a' && b <= 'z', b >= '0' && b <= '9',
			b == '-', b == '_', b == '.', b == '~':
			out.WriteByte(b)
		default:
			fmt.Fprintf(&out, "%%%02X", b)
		}
	}
	return out.String()
}
