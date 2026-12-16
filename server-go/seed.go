// Seed — port 1:1 dari seed.rs:
//  1. master (DEFAULT): upsert profil inverter + app settings. Idempoten, TIDAK destruktif.
//  2. demo  : HANYA jika env ALLOW_DESTRUCTIVE_SEED=1 DAN flag wipe diberikan.
package main

import (
	"bytes"
	"context"
	"embed"
	"encoding/json"
	"errors"
	"fmt"
	"log"
	"math"
	"os"
	"strings"
	"time"

	"github.com/jackc/pgx/v5/pgtype"
	"github.com/jackc/pgx/v5/pgxpool"
)

// profiles/*.json harus disalin identik dari server/profiles/ oleh integrator.
//
//go:embed profiles/*.json
var profilesFS embed.FS

type seedProfileDef struct {
	key, vendor, model, description, file string
}

// Persis konstanta PROFILES di seed.rs (description dari konstanta Rust, bukan file JSON).
var seedProfiles = []seedProfileDef{
	{
		key: "growatt-spf-5000-es", vendor: "Growatt", model: "SPF 5000 ES",
		description: "Off-grid hybrid 5 kW. Baca/tulis Modbus RS485 tervalidasi di lapangan (v1.5).",
		file:        "profiles/growatt-spf-5000-es.json",
	},
	{
		key: "growatt-spf-6000-plus", vendor: "Growatt", model: "SPF 6000 Plus",
		description: "Off-grid hybrid 6 kW. Fisik terpasang; write diaktifkan bertahap setelah cocok LCD (DR-17).",
		file:        "profiles/growatt-spf-6000-plus.json",
	},
	{
		key: "deye-sun-6k-og03", vendor: "Deye", model: "SUN-6.6K-OG03LP1-EU-AM2",
		description: "Off-grid/hybrid 6.6 kW, baterai LV 48 V. Register map Deye single-phase hybrid (FC03 holding, low-word-first) lengkap: telemetri, energi, dan setting baterai/TOU.",
		file:        "profiles/deye-sun-6k-og03.json",
	},
}

// seedMaster — port seed_master(pool, server_url). Dipanggil tiap start (idempoten).
func seedMaster(ctx context.Context, pool *pgxpool.Pool, serverURL string) error {
	for _, p := range seedProfiles {
		data, err := profilesFS.ReadFile(p.file)
		if err != nil {
			return err
		}
		dec := json.NewDecoder(bytes.NewReader(data))
		dec.UseNumber()
		var v map[string]any
		if err := dec.Decode(&v); err != nil {
			return fmt.Errorf("profil JSON rusak: %w", err)
		}
		writableVal, ok := v["writable"]
		if !ok {
			writableVal = []any{}
		}
		metricsVal, ok := v["metrics"]
		if !ok {
			metricsVal = []any{}
		}
		decoderVal, ok := v["decoder"]
		if !ok {
			decoderVal = map[string]any{}
		}
		wb, err := json.Marshal(writableVal)
		if err != nil {
			return err
		}
		mb, err := json.Marshal(metricsVal)
		if err != nil {
			return err
		}
		db_, err := json.Marshal(decoderVal)
		if err != nil {
			return err
		}
		writable, metrics, decoder := string(wb), string(mb), string(db_)
		// validasi format agar decoder rusak tidak lolos diam-diam
		var d DecoderSpec
		if err := json.Unmarshal([]byte(decoder), &d); err != nil {
			return fmt.Errorf("decoder format invalid: %w", err)
		}
		var w []WritableSpec
		if err := json.Unmarshal([]byte(writable), &w); err != nil {
			return fmt.Errorf("writable format invalid: %w", err)
		}
		_, err = pool.Exec(ctx,
			"INSERT INTO profiles (key, vendor, model, protocol, baudrate, description, writable_json, metrics_json, decoder_json) VALUES ($1,$2,$3,'modbus-rtu',9600,$4,$5,$6,$7) ON CONFLICT (key) DO UPDATE SET vendor = EXCLUDED.vendor, model = EXCLUDED.model, description = EXCLUDED.description, writable_json = EXCLUDED.writable_json, metrics_json = EXCLUDED.metrics_json, decoder_json = EXCLUDED.decoder_json",
			p.key, p.vendor, p.model, p.description, writable, metrics, decoder)
		if err != nil {
			return err
		}
	}
	if _, err := pool.Exec(ctx,
		"INSERT INTO app_settings (key, value) VALUES ('weather_thresholds', $1) ON CONFLICT (key) DO NOTHING",
		`{"clearMaxPct":30,"rainMinPct":70}`); err != nil {
		return err
	}
	if _, err := pool.Exec(ctx,
		"INSERT INTO app_settings (key, value) VALUES ('server_url', $1) ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value",
		serverURL); err != nil {
		return err
	}
	return nil
}

// seedDemo — port seed_demo(pool, wipe). Double guard destruktif (P0-3).
func seedDemo(ctx context.Context, pool *pgxpool.Pool, wipe bool) error {
	if !wipe {
		return errors.New("Seed demo bersifat DESTRUKTIF. Jalankan dengan `--demo --wipe` DAN env ALLOW_DESTRUCTIVE_SEED=1 untuk konfirmasi.")
	}
	if os.Getenv("ALLOW_DESTRUCTIVE_SEED") != "1" {
		return errors.New("Env ALLOW_DESTRUCTIVE_SEED=1 tidak diset — seed demo DITOLAK (perbaikan P0-3). Untuk mengisi profil saja jalankan tanpa --demo.")
	}
	log.Printf("SEED DEMO DESTRUKTIF — mengosongkan semua tabel...")
	for _, stmt := range []string{
		"DELETE FROM audits",
		"DELETE FROM commands",
		"DELETE FROM alerts",
		"DELETE FROM readings",
		"DELETE FROM daily_energy",
		"DELETE FROM device_settings",
		"DELETE FROM subscriptions",
		"DELETE FROM devices",
		"DELETE FROM sessions",
		"DELETE FROM users",
		"DELETE FROM app_settings",
		"DELETE FROM weather_days",
		"DELETE FROM notification_log",
		"DELETE FROM notification_prefs",
		"DELETE FROM coupon_redemptions",
		"DELETE FROM coupons",
		"DELETE FROM broadcast_recipients",
		"DELETE FROM broadcasts",
		"DELETE FROM device_achievements",
		"DELETE FROM device_goals",
		"DELETE FROM report_logs",
		"DELETE FROM share_links",
		"DELETE FROM device_group_members",
		"DELETE FROM device_groups",
		"DELETE FROM telegram_link_codes",
		"DELETE FROM telegram_links",
		"DELETE FROM webhook_deliveries",
		"DELETE FROM webhook_endpoints",
		"DELETE FROM api_keys",
	} {
		if _, err := pool.Exec(ctx, stmt); err != nil {
			return err
		}
	}
	if err := seedMaster(ctx, pool, "http://localhost:3000"); err != nil {
		return err
	}
	return seedInsertDemoData(ctx, pool)
}

// ---------------- RNG deterministik (mulberry32, port dari seed.ts) ----------------

type seedMulberry32 struct{ a uint32 }

func (r *seedMulberry32) nextF64() float64 {
	r.a += 0x6d2b79f5
	t := r.a
	t = (t ^ (t >> 15)) * (1 | t)
	t = (t + ((t ^ (t >> 7)) * (61 | t))) ^ t
	return float64(t^(t>>14)) / 4294967296.0
}

// ---------------- simulator daya (port simulateDay dari seed.ts) ----------------

type seedSimRow struct {
	ts                time.Time
	pvW, loadW, battW float64
	soc, gridW, gridV float64
	batV, tempC       float64
	fault             int64
	pvWh, loadWh      float64
	battChargeWh      float64
	battDischargeWh   float64
	gridImportWh      float64
}

type seedWeatherEntry struct {
	factor    float64
	condition string
	cloud     int64
}

type seedLocation struct {
	name     string
	lat, lon float64
}

// seedSimulateDay — port simulate_day. Mengembalikan rows lama + baris hari ini.
func seedSimulateDay(cfgSeed uint32, pvPeakW, batteryKwh float64, house bool,
	weather map[string]seedWeatherEntry, dayStartUTC time.Time, rows []seedSimRow) []seedSimRow {
	rnd := &seedMulberry32{a: cfgSeed + uint32(dayStartUTC.UnixMilli()/86400000)}
	wf, ok := weather[jakartaDayString(dayStartUTC)]
	if !ok {
		wf = seedWeatherEntry{factor: 0.7, condition: "partly", cloud: 50}
	}
	const dtMin = 5.0
	const kw = dtMin / 60.0
	soc := 52.0 + rnd.nextF64()*8.0
	cloudNoise := 1.0
	for m := 0.0; m < 1440.0; m += dtMin {
		ts := dayStartUTC.Add(time.Duration(int64(m*60000.0)) * time.Millisecond)
		shifted := ts.Add(7 * time.Hour)
		minute := float64(shifted.Hour()*60 + shifted.Minute())
		h := minute / 60.0

		const sunrise, sunset = 350.0, 1090.0
		sun := 0.0
		if minute > sunrise && minute < sunset {
			x := (minute - sunrise) / (sunset - sunrise)
			sun = math.Pow(math.Sin(math.Pi*x), 1.25)
		}
		target := wf.factor * (0.72 + 0.28*rnd.nextF64())
		cloudNoise += (target - cloudNoise) * 0.06
		pvW := math.Round(math.Max(pvPeakW*sun*math.Min(cloudNoise, 1.0)*(0.96+0.08*rnd.nextF64()), 0.0))

		loadW := 150.0
		if rnd.nextF64() < 0.12 {
			loadW += 130.0
		}
		if house {
			if h >= 5.5 && h < 8.5 {
				loadW += 380.0*math.Exp(-(h-6.7)*(h-6.7)/1.2) + 60.0
			}
			if h >= 11.0 && h < 14.5 {
				loadW += 240.0 + 80.0*rnd.nextF64()
			}
			if h >= 17.5 && h < 22.5 {
				loadW += 520.0*math.Exp(-(h-19.4)*(h-19.4)/2.6) + 90.0
			}
			loadW += 50.0 * rnd.nextF64()
		} else {
			if h >= 7.5 && h < 17.5 {
				extra := 0.0
				if rnd.nextF64() < 0.18 {
					extra = 1400.0
				}
				loadW += 750.0 + extra
			}
			if h >= 18.0 && h < 21.5 {
				loadW += 260.0 + 60.0*rnd.nextF64()
			}
			loadW += 60.0 * rnd.nextF64()
		}
		loadW = math.Round(loadW)

		var battW, gridW float64
		surplus := pvW - loadW
		maxChargeW := math.Round(batteryKwh * 1000.0 * 0.5)
		maxDischargeW := math.Round(batteryKwh * 1000.0 * 0.6)
		if surplus >= 0.0 && soc < 100.0 {
			c := math.Min(surplus, maxChargeW)
			battW = -c
			soc += (c * dtMin / 60.0 / (batteryKwh * 1000.0)) * 100.0
			if soc >= 100.0 {
				battW = -math.Max(surplus-120.0, 0.0)
				soc = 100.0
			}
		} else if surplus < 0.0 {
			deficit := -surplus
			if soc > 18.0 {
				d := math.Min(deficit, maxDischargeW)
				battW = d
				soc -= (d * dtMin / 60.0 / (batteryKwh * 1000.0)) * 100.0
				deficit -= d
			}
			if deficit > 0.0 && soc < 24.0 && (h >= 22.0 || h < 5.0) {
				g := math.Min(deficit+450.0, 4000.0)
				gridW = g
				battW = -math.Min(450.0, g)
				soc += (math.Min(450.0, g) * dtMin / 60.0 / (batteryKwh * 1000.0)) * 100.0
			}
		}
		soc = math.Max(12.0, math.Min(soc, 100.0))
		tempC := 26.0 + 9.0*sun*wf.factor
		if !house {
			tempC += 4.0
		}
		tempC = math.Round((tempC+2.0*rnd.nextF64())*10.0) / 10.0

		battChargeWh, battDischargeWh, gridImportWh := 0.0, 0.0, 0.0
		if battW < 0.0 {
			battChargeWh = -battW * kw
		}
		if battW > 0.0 {
			battDischargeWh = battW * kw
		}
		if gridW > 0.0 {
			gridImportWh = gridW * kw
		}
		gridV := 0.0
		if gridW > 0.0 {
			gridV = 228.0
		}
		rows = append(rows, seedSimRow{
			ts: ts, pvW: pvW, loadW: loadW, battW: battW,
			soc: math.Round(soc*10.0) / 10.0, gridW: gridW, gridV: gridV,
			batV:  math.Round((48.0+(soc-50.0)*0.06)*100.0) / 100.0,
			fault: 0, tempC: tempC,
			pvWh: pvW * kw, loadWh: loadW * kw,
			battChargeWh: battChargeWh, battDischargeWh: battDischargeWh,
			gridImportWh: gridImportWh,
		})
	}
	return rows
}

func seedJakartaStart(now time.Time) time.Time {
	d, _ := parseDate(jakartaDayString(now))
	return startOfJakartaDay(d)
}

// seedAgo — now - hours (millisecond trunc seperti Rust `as i64`).
func seedAgo(now time.Time, hours float64) time.Time {
	return now.Add(-time.Duration(int64(hours*3600.0*1000.0)) * time.Millisecond)
}

// seedRound2 — gaya Rust `.round()*100/100` (half away from zero).
func seedRound2(v float64) float64 { return math.Round(v*100.0) / 100.0 }

func seedPoolSecret() string {
	// seed demo mengenkripsi token dengan APP_SECRET runtime
	s := os.Getenv("APP_SECRET")
	if s == "" {
		log.Printf("APP_SECRET kosong saat seed demo — tokenEnc memakai kunci placeholder")
		return "seed-demo-secret"
	}
	return s
}

type seedDemoDevice struct {
	id, token, name, serial, profile, location string
	lat, lon                                   float64
	owner                                      *string
}

func seedInsertDemoData(ctx context.Context, pool *pgxpool.Pool) error {
	now := time.Now().UTC()
	todayJkt := seedJakartaStart(now)

	// --- users (password hash Argon2id) ---
	ownerID := genID()
	budiID := genID()
	if _, err := pool.Exec(ctx,
		"INSERT INTO users (id, name, email, password_hash, role, locale, rate_rp_per_kwh, telegram_enabled, telegram_events) VALUES ($1,'Owner PolarBear','owner@polarbear.id',$2,'admin','id',1444.7,false,'fault,warning,offline,low_soc')",
		ownerID, hashPassword("polarbear123")); err != nil {
		return err
	}
	if _, err := pool.Exec(ctx,
		"INSERT INTO users (id, name, email, password_hash, role, locale, rate_rp_per_kwh, telegram_enabled, telegram_events) VALUES ($1,'Budi Santoso','budi@contoh.id',$2,'client','id',1444.7,false,'fault,offline,low_soc')",
		budiID, hashPassword("budi12345")); err != nil {
		return err
	}

	// --- cuaca 30 hari lalu + 6 ke depan, 3 lokasi ---
	locations := []seedLocation{
		{name: "Rumah — Bandung", lat: -6.914444, lon: 107.606667},
		{name: "Kedai Kopi Senja — Jakarta", lat: -6.2088, lon: 106.8456},
		{name: "Toko Ladang — Depok", lat: -6.4, lon: 106.816666},
	}
	wrnd := &seedMulberry32{a: 20261202}
	type seedCond struct {
		name               string
		cloudMin, cloudMax float64
		fMin, fMax, prob   float64
	}
	conditions := []seedCond{
		{name: "clear", cloudMin: 4.0, cloudMax: 22.0, fMin: 0.88, fMax: 1.0, prob: 0.34},
		{name: "partly", cloudMin: 32.0, cloudMax: 62.0, fMin: 0.55, fMax: 0.85, prob: 0.30},
		{name: "cloudy", cloudMin: 66.0, cloudMax: 85.0, fMin: 0.30, fMax: 0.50, prob: 0.21},
		{name: "rain", cloudMin: 80.0, cloudMax: 97.0, fMin: 0.14, fMax: 0.30, prob: 0.15},
	}
	perLoc := map[string]map[string]seedWeatherEntry{}
	for _, loc := range locations {
		key := locKey(loc.lat, loc.lon)
		daysMap := map[string]seedWeatherEntry{}
		for i := -29; i <= 6; i++ {
			d := todayJkt.Add(time.Duration(i) * 24 * time.Hour)
			day := jakartaDayString(d)
			acc := 0.0
			r := wrnd.nextF64()
			picked := conditions[1]
			for _, c := range conditions {
				acc += c.prob
				if r <= acc {
					picked = c
					break
				}
			}
			cloud := picked.cloudMin + wrnd.nextF64()*(picked.cloudMax-picked.cloudMin)
			factor := picked.fMin + wrnd.nextF64()*(picked.fMax-picked.fMin)
			entry := seedWeatherEntry{factor: factor, condition: picked.name, cloud: int64(math.Round(cloud))}
			daysMap[day] = entry
			tempMin := math.Round((22.5+wrnd.nextF64()*2.5)*10.0) / 10.0
			tempMax := math.Round((30.0+wrnd.nextF64()*4.5)*10.0) / 10.0
			humidity := math.Round(62.0 + wrnd.nextF64()*28.0)
			wind := math.Round((6.0+wrnd.nextF64()*14.0)*10.0) / 10.0
			precip := 0.0
			if picked.name == "rain" {
				precip = math.Round(wrnd.nextF64() * 22.0)
			}
			if _, err := pool.Exec(ctx,
				"INSERT INTO weather_days (id, loc_key, day, cloud_pct, condition, temp_min_c, temp_max_c, humidity, wind_kph, precip_mm, forecast) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11) ON CONFLICT (loc_key, day) DO UPDATE SET cloud_pct = EXCLUDED.cloud_pct, condition = EXCLUDED.condition",
				genID(), key, day, math.Round(cloud), picked.name, tempMin, tempMax, humidity, wind, precip, i > 0); err != nil {
				return err
			}
		}
		perLoc[key] = daysMap
	}

	// --- devices ---
	d1 := seedDemoDevice{id: genID(), token: genDeviceToken(), name: "Inverter Garasi", serial: "GW5K-SPF-8821", profile: "growatt-spf-5000-es", location: locations[0].name, lat: locations[0].lat, lon: locations[0].lon, owner: &budiID}
	d2 := seedDemoDevice{id: genID(), token: genDeviceToken(), name: "Inverter Rooftop", serial: "GW6K-PLUS-4410", profile: "growatt-spf-6000-plus", location: locations[1].name, lat: locations[1].lat, lon: locations[1].lon, owner: &budiID}
	d3 := seedDemoDevice{id: genID(), token: genDeviceToken(), name: "Inverter Toko Baru", serial: "DEYE-66K-OG-2201", profile: "deye-sun-6k-og03", location: locations[2].name, lat: locations[2].lat, lon: locations[2].lon}
	secret := seedPoolSecret()
	for _, d := range []seedDemoDevice{d1, d2, d3} {
		status := "online"
		var lastSeen any = now.Add(-2 * time.Minute)
		if d.id == d3.id {
			status = "offline"
			lastSeen = nil
		}
		if _, err := pool.Exec(ctx,
			"INSERT INTO devices (id, name, serial, token_hash, token_enc, profile_key, location, lat, lon, loc_key, owner_user_id, status, last_seen_at) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13)",
			d.id, d.name, d.serial, sha256Hex(d.token), encryptToken(secret, d.token), d.profile, d.location, d.lat, d.lon, locKey(d.lat, d.lon), strPtrOrNilExec(d.owner), status, lastSeen); err != nil {
			return err
		}
	}

	// --- subscriptions ---
	for _, sub := range []struct {
		dev                string
		plan               string
		daysStart, daysEnd int
		price              float64
	}{
		{dev: d1.id, plan: "m6", daysStart: -30, daysEnd: 150, price: 800000.0},
		{dev: d2.id, plan: "m3", daysStart: -12, daysEnd: 78, price: 450000.0},
	} {
		if _, err := pool.Exec(ctx,
			"INSERT INTO subscriptions (id, device_id, plan, status, starts_at, expires_at, price_rp) VALUES ($1,$2,$3,'active',$4,$5,$6)",
			genID(), sub.dev, sub.plan,
			now.Add(time.Duration(sub.daysStart)*24*time.Hour),
			now.Add(time.Duration(sub.daysEnd)*24*time.Hour), sub.price); err != nil {
			return err
		}
	}

	// --- device settings ---
	ds1, err := json.Marshal(map[string]any{
		"output_source_priority": "SBU", "charger_source_priority": "PV first",
		"uti_out_start": 22, "uti_out_end": 5, "buzzer": true,
		"ac_charge_max_a": 10, "bulk_v": 56.4, "float_v": 54.0, "low_v": 46.0,
	})
	if err != nil {
		return err
	}
	if _, err := pool.Exec(ctx, "INSERT INTO device_settings (device_id, values) VALUES ($1, $2)", d1.id, string(ds1)); err != nil {
		return err
	}
	ds2, err := json.Marshal(map[string]any{
		"output_source_priority": "SBU", "charger_source_priority": "PV first",
		"uti_out_start": 23, "uti_out_end": 4, "ac_charge_max_a": 8, "bulk_v": 56.4, "float_v": 54.0, "low_v": 46.0,
	})
	if err != nil {
		return err
	}
	if _, err := pool.Exec(ctx, "INSERT INTO device_settings (device_id, values) VALUES ($1, $2)", d2.id, string(ds2)); err != nil {
		return err
	}

	// --- generate readings (30 hari device 1, 14 hari device 2) ---
	if err := seedGenDeviceReadings(ctx, pool, d1.id, 4211, 4300.0, 10.2, true, 30, perLoc, locations[0]); err != nil {
		return err
	}
	if err := seedGenDeviceReadings(ctx, pool, d2.id, 9177, 5100.0, 15.4, false, 14, perLoc, locations[1]); err != nil {
		return err
	}

	// --- riwayat command + audit ---
	if _, err := pool.Exec(ctx,
		"INSERT INTO commands (id, device_id, reg, value, label, key, old_shown, status, detail, created_at, sent_at, result_at, result_detail) VALUES ($1,$2,34,10,'Batas Arus AC Charge (A)','ac_charge_max_a','20','ack_ok','via UI oleh admin',$3,$4,$5,'read-back: 10')",
		genID(), d1.id,
		now.Add(-8*time.Hour), now.Add(-8*time.Hour).Add(2*time.Second), now.Add(-8*time.Hour).Add(6*time.Second)); err != nil {
		return err
	}
	if _, err := pool.Exec(ctx,
		"INSERT INTO commands (id, device_id, reg, value, label, key, old_shown, status, detail, created_at, sent_at, result_at, result_detail) VALUES ($1,$2,2,0,'Prioritas Sumber Charger','charger_source_priority','PV+Utility','ack_ok','via UI oleh admin',$3,$4,$5,'read-back: 0')",
		genID(), d2.id,
		now.Add(-72*time.Hour), now.Add(-72*time.Hour).Add(2*time.Second), now.Add(-72*time.Hour).Add(6*time.Second)); err != nil {
		return err
	}

	onboardTarget := "Inverter Garasi (GW5K-SPF-8821)"
	onboardNew := "growatt-spf-5000-es"
	writeTarget := "Batas Arus AC Charge (A) (reg 34)"
	writeNew := "10"
	renewNew := "2027-02-19"
	assignTarget := "Inverter Rooftop"
	assignNew := "budi@contoh.id"
	locTarget := "Inverter Garasi"
	locNew := "Rumah — Bandung (-6.91,107.61)"
	for _, a := range []struct {
		user, actor, action string
		target, newVal      *string
		hours               float64
	}{
		{user: ownerID, actor: "login:owner@polarbear.id", action: "login_ok", hours: 9.0},
		{user: ownerID, actor: "admin", action: "onboard", target: &onboardTarget, newVal: &onboardNew, hours: 8.5},
		{user: ownerID, actor: "admin", action: "write_setting", target: &writeTarget, newVal: &writeNew, hours: 8.0},
		{user: ownerID, actor: "admin", action: "subscription_renew", newVal: &renewNew, hours: 72.0},
		{user: ownerID, actor: "admin", action: "device_assign", target: &assignTarget, newVal: &assignNew, hours: 71.0},
		{user: budiID, actor: "login:budi@contoh.id", action: "login_ok", hours: 5.0},
		{user: budiID, actor: "client:budi@contoh.id", action: "device_location", target: &locTarget, newVal: &locNew, hours: 4.0},
	} {
		var devArg *string
		switch a.action {
		case "onboard", "write_setting", "device_location":
			devArg = &d1.id
		case "subscription_renew", "device_assign":
			devArg = &d2.id
		}
		if _, err := pool.Exec(ctx,
			"INSERT INTO audits (id, device_id, user_id, actor, action, target, new_val, ts) VALUES ($1,$2,$3,$4,$5,$6,$7,$8)",
			genID(), strPtrOrNilExec(devArg), a.user, a.actor, a.action,
			strPtrOrNilExec(a.target), strPtrOrNilExec(a.newVal), seedAgo(now, a.hours)); err != nil {
			return err
		}
	}

	// --- scripted alerts ---
	for _, al := range []struct {
		dev                 string
		atype, sev, message string
		hours               float64
	}{
		{dev: d1.id, atype: "low_soc", sev: "warning", hours: 26.0, message: "SOC 19% pukul 02:10 — baterai hampir habis, AC-charge fallback aktif."},
		{dev: d1.id, atype: "device_offline", sev: "critical", hours: 76.0, message: "Gateway offline 45 menit — koneksi WiFi terputus (auto-reconnect berhasil)."},
		{dev: d1.id, atype: "info", sev: "info", hours: 74.0, message: "Gateway kembali online — 44 menit data ditangguhkan di buffer offline, sudah dikirim."},
		{dev: d2.id, atype: "subscription_reminder", sev: "info", hours: 144.0, message: "Langganan Inverter Rooftop berakhir dalam 7 hari (H-7)."},
		{dev: d2.id, atype: "high_temp", sev: "warning", hours: 99.0, message: "Suhu inverter 51°C — ventilasi ruang perlu diperiksa."},
		{dev: d2.id, atype: "over_load", sev: "warning", hours: 17.0, message: "Beban 5.9 kW > 90% kapasitas inverter selama 4 menit."},
		{dev: d1.id, atype: "setting_changed", sev: "info", hours: 8.0, message: `Pengaturan "Batas Arus AC Charge (A)" diubah 20 → 10 oleh admin — read-back OK.`},
		{dev: d1.id, atype: "info", sev: "info", hours: 200.0, message: "Gateway terhubung pertama kali — provisioning selesai."},
	} {
		var readArg any
		if al.hours > 48.0 {
			readArg = seedAgo(now, al.hours-1.0)
		}
		if _, err := pool.Exec(ctx,
			"INSERT INTO alerts (id, device_id, type, severity, message, ts, delivered, read_at) VALUES ($1,$2,$3,$4,$5,$6,true,$7)",
			genID(), al.dev, al.atype, al.sev, al.message, seedAgo(now, al.hours), readArg); err != nil {
			return err
		}
	}

	// app settings demo
	if _, err := pool.Exec(ctx,
		"INSERT INTO app_settings (key, value) VALUES ('server_url', 'http://localhost:3000') ON CONFLICT (key) DO NOTHING"); err != nil {
		return err
	}

	// tampilkan token device demo (opsional berguna utk smoke test — hanya di seed demo)
	log.Printf("DEMO TOKENS — Inverter Garasi: %s | Inverter Rooftop: %s", d1.token, d2.token)

	var nUsers, nDevices, nReadings int64
	if err := pool.QueryRow(ctx,
		"SELECT (SELECT COUNT(1) FROM users), (SELECT COUNT(1) FROM devices), (SELECT COUNT(1) FROM readings)",
	).Scan(&nUsers, &nDevices, &nReadings); err != nil {
		return err
	}
	log.Printf("SEED OK users=%d devices=%d readings=%d", nUsers, nDevices, nReadings)
	return nil
}

func seedGenDeviceReadings(ctx context.Context, pool *pgxpool.Pool, deviceID string, seed uint32,
	pvPeak, batteryKwh float64, house bool, days int,
	perLoc map[string]map[string]seedWeatherEntry, loc seedLocation) error {
	now := time.Now().UTC()
	todayJkt := seedJakartaStart(now)
	key := locKey(loc.lat, loc.lon)
	weatherMap := perLoc[key]
	var rows []seedSimRow
	for i := -days + 1; i <= 0; i++ {
		dayStart := todayJkt.Add(time.Duration(i) * 24 * time.Hour)
		end := dayStart.Add(24 * time.Hour)
		if i == 0 {
			end = now
		}
		before := len(rows)
		rows = seedSimulateDay(seed, pvPeak, batteryKwh, house, weatherMap, dayStart, rows)
		// buang baris dengan ts > end mulai dari belakang
		for len(rows) > before && rows[len(rows)-1].ts.After(end) {
			rows = rows[:len(rows)-1]
		}
	}

	// insert batch (batch 500 baris)
	const cols = "INSERT INTO readings (id, device_id, ts, ts_source, pv_w, load_w, batt_w, soc, grid_w, grid_v, bat_v, temp_c, fault, warning, pv_wh, load_wh, batt_charge_wh, batt_discharge_wh, grid_import_wh) VALUES "
	for start := 0; start < len(rows); start += 500 {
		end := start + 500
		if end > len(rows) {
			end = len(rows)
		}
		chunk := rows[start:end]
		var sb strings.Builder
		sb.WriteString(cols)
		args := make([]any, 0, len(chunk)*19)
		n := 0
		for ri, r := range chunk {
			if ri > 0 {
				sb.WriteString(",")
			}
			sb.WriteString("(")
			for j := 0; j < 19; j++ {
				if j > 0 {
					sb.WriteString(",")
				}
				n++
				fmt.Fprintf(&sb, "$%d", n)
			}
			sb.WriteString(")")
			args = append(args,
				genID(), deviceID, r.ts, "device", r.pvW, r.loadW, r.battW, r.soc, r.gridW, r.gridV, r.batV, r.tempC,
				int32(r.fault), int32(0), r.pvWh, r.loadWh, r.battChargeWh, r.battDischargeWh, r.gridImportWh)
		}
		if _, err := pool.Exec(ctx, sb.String(), args...); err != nil {
			return err
		}
	}

	// daily_energy langsung (hemat waktu — daripada menghitung ulang via cagg)
	daily := map[string][5]float64{}
	for _, r := range rows {
		day := jakartaDayString(r.ts)
		e := daily[day]
		e[0] += r.pvWh / 1000.0
		e[1] += r.loadWh / 1000.0
		e[2] += r.battChargeWh / 1000.0
		e[3] += r.battDischargeWh / 1000.0
		e[4] += r.gridImportWh / 1000.0
		daily[day] = e
	}
	for day, e := range daily {
		hemat := math.Max(e[0]+e[3]-e[2], 0.0)
		w, ok := perLoc[key][day]
		if !ok {
			w = seedWeatherEntry{factor: 0.7, condition: "partly", cloud: 50}
		}
		dayDate, err := parseDate(day)
		if err != nil {
			return fmt.Errorf("bad day: %w", err)
		}
		if _, err := pool.Exec(ctx,
			"INSERT INTO daily_energy (device_id, day, pv_kwh, load_kwh, batt_charge_kwh, batt_discharge_kwh, grid_import_kwh, hemat_kwh, weather_condition, cloud_pct) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) ON CONFLICT (device_id, day) DO UPDATE SET pv_kwh = EXCLUDED.pv_kwh, hemat_kwh = EXCLUDED.hemat_kwh, weather_condition = EXCLUDED.weather_condition, cloud_pct = EXCLUDED.cloud_pct",
			deviceID, pgtype.Date{Time: dayDate, Valid: true},
			seedRound2(e[0]), seedRound2(e[1]), seedRound2(e[2]), seedRound2(e[3]), seedRound2(e[4]),
			seedRound2(hemat), w.condition, float64(w.cloud)); err != nil {
			return err
		}
	}
	return nil
}
