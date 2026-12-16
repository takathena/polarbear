// B2 Gamifikasi — port 1:1 dari gamify.rs: streak, target harian, lencana keluarga.
// Streak dihitung langsung dari daily_energy (tanpa tabel); lencana di device_achievements.
package main

import (
	"context"
	"strconv"
	"time"

	"github.com/jackc/pgx/v5"
)

var badgeLabels = [][2]string{
	{"streak", "Streak Target — capai target harian beruntun, naik level sampai 180 hari"},
	{"first_target", "Langkah Pertama — hari pertama capai target harian"},
	{"dawn_champion", "Juara Fajar — PV rutin menyala sebelum jam 7"},
	{"dusk_champion", "Juara Senja — PV rutin menyala sampai sore"},
	{"hemat_kwh", "Hemat kWh — akumulasi hemat, naik level sampai 4.000 kWh"},
	{"hemat_rp", "Hemat Rupiah — akumulasi nilai hemat, naik level sampai Rp 1 miliar"},
	{"pv_total", "Produksi PV — total produksi panel, naik level sampai 4.000 kWh"},
	{"pv_day15", "Hari Terang — produksi PV 20 kWh dalam sehari"},
	{"batt_total", "Discharge Baterai — total energi baterai, naik level sampai 1.000 kWh"},
	{"offgrid", "Mandiri PLN — hari tanpa impor grid, naik level sampai 30 hari"},
	{"goal_month", "Penembus Target — target bulan tercapai"},
	{"month50", "Sebulan Besar — hemat 250 kWh dalam sebulan"},
}

func gamBl(code string) string {
	for _, bl := range badgeLabels {
		if bl[0] == code {
			return bl[1]
		}
	}
	return ""
}

type gamOldBadge struct {
	Code  string
	Level int64
}

// Satu slot lencana berkeluarga: metrik yang sama menaikkan LEVEL slot itu.
type BadgeFam struct {
	Code       string
	Thresholds []float64
	Rewards    []int64
	Old        []gamOldBadge
}

var badgeFams = []BadgeFam{
	{Code: "streak", Thresholds: []float64{3, 7, 15, 30, 90, 180}, Rewards: []int64{3, 5, 7, 14, 30, 60},
		Old: []gamOldBadge{{"streak3", 1}, {"streak7", 2}, {"streak15", 3}, {"streak30", 4}, {"streak90", 5}, {"streak180", 6}}},
	{Code: "first_target", Thresholds: []float64{1}, Rewards: []int64{3}, Old: []gamOldBadge{{"first_target", 1}}},
	{Code: "dawn_champion", Thresholds: []float64{1}, Rewards: []int64{7}, Old: []gamOldBadge{{"dawn_champion", 1}}},
	{Code: "dusk_champion", Thresholds: []float64{1}, Rewards: []int64{7}, Old: []gamOldBadge{{"dusk_champion", 1}}},
	{Code: "hemat_kwh", Thresholds: []float64{100, 1000, 4000}, Rewards: []int64{3, 7, 30},
		Old: []gamOldBadge{{"kwh100", 1}, {"kwh1000", 2}, {"kwh500", 3}}},
	{Code: "hemat_rp", Thresholds: []float64{1_000_000, 5_000_000, 25_000_000, 100_000_000, 1_000_000_000}, Rewards: []int64{7, 14, 30, 60, 90},
		Old: []gamOldBadge{{"rp1jt", 1}, {"rp5jt", 2}, {"rp25jt", 3}, {"rp100jt", 4}, {"rp1m", 5}}},
	{Code: "pv_total", Thresholds: []float64{1000, 4000}, Rewards: []int64{7, 30}, Old: []gamOldBadge{{"pv1000", 1}}},
	{Code: "pv_day15", Thresholds: []float64{20}, Rewards: []int64{7}, Old: []gamOldBadge{{"pv_day15", 1}}},
	{Code: "batt_total", Thresholds: []float64{500, 1000}, Rewards: []int64{14, 30}, Old: []gamOldBadge{{"batt500", 1}}},
	{Code: "offgrid", Thresholds: []float64{1, 7, 30}, Rewards: []int64{3, 7, 30},
		Old: []gamOldBadge{{"day_offgrid", 1}, {"offgrid7", 2}}},
	{Code: "goal_month", Thresholds: []float64{1}, Rewards: []int64{14}, Old: []gamOldBadge{{"goal_month", 1}}},
	{Code: "month50", Thresholds: []float64{250}, Rewards: []int64{30}, Old: []gamOldBadge{{"month50", 1}}},
}

func gamFam(code string) *BadgeFam {
	for i := range badgeFams {
		if badgeFams[i].Code == code {
			return &badgeFams[i]
		}
	}
	panic("gamify: unknown badge code " + code)
}

// Reward masa aktif (hari) untuk mencapai `level` pada keluarga `code`.
func badgeRewardDays(code string, level int64) int64 {
	if level < 1 {
		return 0
	}
	rewards := gamFam(code).Rewards
	if level-1 >= int64(len(rewards)) {
		return 0
	}
	return rewards[level-1]
}

func gamReachedLevel(code string, value float64) int64 {
	var n int64
	for _, t := range gamFam(code).Thresholds {
		if value >= t {
			n++
		}
	}
	return n
}

// Target bulanan efektif: nilai user, atau otomatis (rata-rata hemat 3 bulan
// terakhir, minimum 30 kWh) bila user tidak pernah mengisi.
func effectiveGoal(ctx context.Context, s *AppState, deviceID string) (float64, bool, error) {
	var userGoal *float64
	err := s.Pool.QueryRow(ctx, "SELECT monthly_kwh FROM device_goals WHERE device_id = $1", deviceID).Scan(&userGoal)
	if err != nil && err != pgx.ErrNoRows {
		return 0, false, err
	}
	if userGoal != nil && *userGoal > 0 {
		return *userGoal, false, nil
	}
	var auto *float64
	err = s.Pool.QueryRow(ctx,
		"SELECT AVG(m.h) FROM (SELECT date_trunc('month', day) AS mo, SUM(hemat_kwh) AS h "+
			"FROM daily_energy WHERE device_id = $1 "+
			"AND day >= (now() + interval '7 hours')::date - interval '3 months' "+
			"AND day < (now() + interval '7 hours')::date GROUP BY mo) m", deviceID).Scan(&auto)
	if err != nil {
		auto = nil
	}
	v := 30.0
	if auto != nil {
		v = *auto
	}
	if v < 30.0 {
		v = 30.0
	}
	return v, true, nil
}

type GamifySnapshot struct {
	GoalKwh       float64
	GoalAuto      bool
	DailyTarget   float64
	MonthTotal    float64
	TodayHemat    float64
	Streak        int64
	BestStreak    int64
	Days          []any
	TotalHematKwh float64
	TotalPvKwh    float64
	TotalBattKwh  float64
	OffgridDays   int64
}

func gamTodayAnchor() time.Time {
	d, _ := parseDate(jakartaDayString(time.Now().UTC()))
	return d
}

func gamParseYearMonth(month string) (int, uint32) {
	y, m := 2026, uint32(1)
	if len(month) >= 7 {
		if v, err := strconv.Atoi(month[0:4]); err == nil {
			y = v
		}
		if v, err := strconv.Atoi(month[5:7]); err == nil && v >= 0 {
			m = uint32(v)
		}
	}
	return y, m
}

func gamMonthBounds(month string) (time.Time, time.Time) {
	y, m := gamParseYearMonth(month)
	start := time.Date(y, time.Month(m), 1, 0, 0, 0, 0, time.UTC)
	if m < 1 || m > 12 {
		// Rust: from_ymd_opt(...).unwrap_or(today_anchor()) untuk start.
		start = gamTodayAnchor()
	}
	var next time.Time
	if m == 12 {
		next = time.Date(y+1, 1, 1, 0, 0, 0, 0, time.UTC)
	} else {
		next = time.Date(y, time.Month(m+1), 1, 0, 0, 0, 0, time.UTC)
	}
	return start, next
}

// Snapshot gamifikasi satu device untuk bulan (default: bulan berjalan WIB).
// month nil = bulan berjalan; string selain 7 karakter juga bulan berjalan (seperti Rust).
func gamifySnapshot(ctx context.Context, s *AppState, deviceID string, month *string) (*GamifySnapshot, error) {
	today := gamTodayAnchor()
	monthStr := today.Format("2006-01")
	if month != nil && len(*month) == 7 {
		monthStr = *month
	}
	goalKwh, goalAuto, err := effectiveGoal(ctx, s, deviceID)
	if err != nil {
		return nil, err
	}
	dailyTarget := goalKwh / 30.0

	start, end := gamMonthBounds(monthStr)
	type gamDayRow struct {
		day                 time.Time
		hemat, pv, load     float64
		battCharge, battDis float64
		gridImport          float64
	}
	var rows []gamDayRow
	qrows, err := s.Pool.Query(ctx,
		"SELECT day, hemat_kwh, pv_kwh, load_kwh, batt_charge_kwh, batt_discharge_kwh, grid_import_kwh "+
			"FROM daily_energy WHERE device_id = $1 AND day >= $2 AND day < $3 ORDER BY day ASC",
		deviceID, start, end)
	if err != nil {
		return nil, err
	}
	for qrows.Next() {
		var r gamDayRow
		if err := qrows.Scan(&r.day, &r.hemat, &r.pv, &r.load, &r.battCharge, &r.battDis, &r.gridImport); err != nil {
			qrows.Close()
			return nil, err
		}
		rows = append(rows, r)
	}
	if err := qrows.Err(); err != nil {
		return nil, err
	}
	qrows.Close()

	var monthTotal, todayHemat float64
	todayStr := today.Format("2006-01-02")
	for _, r := range rows {
		monthTotal += r.hemat
		if r.day.Format("2006-01-02") == todayStr {
			todayHemat = r.hemat
		}
	}

	// streak: hari beruntun memenuhi target harian, mundur dari hari ini
	// melintasi batas bulan (jendela 400 hari). Hari ini belum memenuhi tidak memutus.
	type gamStreakRow struct {
		day   time.Time
		hemat float64
	}
	var streakRows []gamStreakRow
	qrows, err = s.Pool.Query(ctx,
		"SELECT day, hemat_kwh FROM daily_energy WHERE device_id = $1 "+
			"AND day >= (now() + interval '7 hours')::date - INTERVAL '400 days' ORDER BY day ASC", deviceID)
	if err != nil {
		return nil, err
	}
	for qrows.Next() {
		var r gamStreakRow
		if err := qrows.Scan(&r.day, &r.hemat); err != nil {
			qrows.Close()
			return nil, err
		}
		streakRows = append(streakRows, r)
	}
	if err := qrows.Err(); err != nil {
		return nil, err
	}
	qrows.Close()

	byDay := map[string]float64{}
	for _, r := range streakRows {
		byDay[r.day.Format("2006-01-02")] = r.hemat
	}
	var streak int64
	cursor := today
	skippedToday := false
	for {
		hemat, ok := byDay[cursor.Format("2006-01-02")]
		if !ok {
			break
		}
		if hemat >= dailyTarget {
			streak++
		} else if cursor.Equal(today) && !skippedToday {
			skippedToday = true
		} else {
			break
		}
		cursor = cursor.AddDate(0, 0, -1)
	}

	var bestStreak int64
	{
		var run int64
		var prev *time.Time
		for _, r := range streakRows {
			if prev != nil {
				if int64(r.day.Sub(*prev).Hours()/24) != 1 {
					run = 0
				}
			}
			if r.hemat >= dailyTarget {
				run++
				if run > bestStreak {
					bestStreak = run
				}
			} else {
				run = 0
			}
			day := r.day
			prev = &day
		}
	}

	days := []any{}
	for _, r := range rows {
		ratio := 0.0
		if dailyTarget > 0 {
			ratio = r.hemat / dailyTarget
		}
		state := "gray"
		if ratio >= 1.0 {
			state = "green"
		} else if ratio >= 0.8 {
			state = "yellow"
		}
		days = append(days, Obj{
			"day":      r.day.Format("2006-01-02"),
			"hematKwh": round2(r.hemat), "pvKwh": round2(r.pv), "loadKwh": round2(r.load),
			"battChargeKwh": round2(r.battCharge), "battDischargeKwh": round2(r.battDis),
			"gridImportKwh": round2(r.gridImport), "targetKwh": round2(dailyTarget),
			"state": state,
		})
	}

	var totalHemat, totalPv, totalBatt float64
	var offgrid int64
	err = s.Pool.QueryRow(ctx,
		"SELECT COALESCE(SUM(hemat_kwh),0), COALESCE(SUM(pv_kwh),0), COALESCE(SUM(batt_discharge_kwh),0), "+
			"COUNT(*) FILTER (WHERE grid_import_kwh <= 0.01 AND load_kwh > 1) "+
			"FROM daily_energy WHERE device_id = $1", deviceID).Scan(&totalHemat, &totalPv, &totalBatt, &offgrid)
	if err != nil {
		return nil, err
	}

	return &GamifySnapshot{
		GoalKwh: round2(goalKwh), GoalAuto: goalAuto, DailyTarget: round2(dailyTarget),
		MonthTotal: round2(monthTotal), TodayHemat: round2(todayHemat),
		Streak: streak, BestStreak: bestStreak, Days: days,
		TotalHematKwh: round2(totalHemat), TotalPvKwh: round2(totalPv),
		TotalBattKwh: round2(totalBatt), OffgridDays: offgrid,
	}, nil
}

type gamWant struct {
	code  string
	level int64
}

// Pengecekan lencana: menyisipkan/menaikkan lencana yang diraih, mengembalikan yang BARU.
func checkBadges(ctx context.Context, s *AppState, deviceID string) ([]any, error) {
	snap, err := gamifySnapshot(ctx, s, deviceID, nil)
	if err != nil {
		return nil, err
	}
	earned := []any{}
	var want []gamWant
	pushIf := func(code string, value float64) {
		if lv := gamReachedLevel(code, value); lv > 0 {
			want = append(want, gamWant{code, lv})
		}
	}
	pushIf("streak", float64(snap.Streak))
	if snap.MonthTotal >= 1000.0 {
		want = append(want, gamWant{"goal_month", 1})
	}

	var total float64
	if err := s.Pool.QueryRow(ctx,
		"SELECT COALESCE(SUM(hemat_kwh),0) FROM daily_energy WHERE device_id = $1", deviceID).Scan(&total); err != nil {
		return nil, err
	}
	pushIf("hemat_kwh", total)

	rate := 1444.7
	{
		var r *float64
		err := s.Pool.QueryRow(ctx,
			"SELECT COALESCE(u.rate_rp_per_kwh, 0) FROM devices d LEFT JOIN users u ON u.id = d.owner_user_id WHERE d.id = $1",
			deviceID).Scan(&r)
		if err != nil && err != pgx.ErrNoRows {
			return nil, err
		}
		if r != nil && *r > 0 {
			rate = *r
		}
	}
	pushIf("hemat_rp", total*rate)

	if snap.DailyTarget > 0 {
		var hit int64
		if err := s.Pool.QueryRow(ctx,
			"SELECT COUNT(*) FROM daily_energy WHERE device_id = $1 AND hemat_kwh >= $2",
			deviceID, snap.DailyTarget).Scan(&hit); err != nil {
			return nil, err
		}
		if hit > 0 {
			want = append(want, gamWant{"first_target", 1})
		}
	}

	var pvTotal, pvMaxDay, battTotal float64
	var offgridDays, dayCount int64
	if err := s.Pool.QueryRow(ctx,
		"SELECT COALESCE(SUM(pv_kwh),0), COALESCE(MAX(pv_kwh),0), COALESCE(SUM(batt_discharge_kwh),0), "+
			"COUNT(*) FILTER (WHERE grid_import_kwh <= 0.01 AND load_kwh > 1), COUNT(*) "+
			"FROM daily_energy WHERE device_id = $1", deviceID).
		Scan(&pvTotal, &pvMaxDay, &battTotal, &offgridDays, &dayCount); err != nil {
		return nil, err
	}
	_ = dayCount
	pushIf("pv_total", pvTotal)
	pushIf("pv_day15", pvMaxDay)
	pushIf("batt_total", battTotal)
	pushIf("offgrid", float64(offgridDays))

	var bestMonth float64
	if err := s.Pool.QueryRow(ctx,
		"SELECT COALESCE(MAX(h),0) FROM (SELECT SUM(hemat_kwh) AS h FROM daily_energy WHERE device_id = $1 GROUP BY date_trunc('month', day)) m",
		deviceID).Scan(&bestMonth); err != nil {
		return nil, err
	}
	pushIf("month50", bestMonth)

	collectHours := func(sql string) ([]float64, error) {
		qrows, err := s.Pool.Query(ctx, sql, deviceID)
		if err != nil {
			return nil, err
		}
		defer qrows.Close()
		var out []float64
		for qrows.Next() {
			var h float64
			if err := qrows.Scan(&h); err != nil {
				return nil, err
			}
			out = append(out, h)
		}
		return out, qrows.Err()
	}

	lastHours, err := collectHours(
		"SELECT MAX(EXTRACT(HOUR FROM (ts + interval '7 hours')))::double precision AS h " +
			"FROM readings WHERE device_id = $1 AND pv_w > 5 " +
			"AND ts >= now() - interval '14 days' " +
			"GROUP BY (ts + interval '7 hours')::date")
	if err != nil {
		return nil, err
	}
	if len(lastHours) >= 5 {
		avg := 0.0
		for _, h := range lastHours {
			avg += h
		}
		if avg/float64(len(lastHours)) >= 17.5 {
			want = append(want, gamWant{"dusk_champion", 1})
		}
	}

	firstHours, err := collectHours(
		"SELECT MIN(EXTRACT(HOUR FROM (ts + interval '7 hours')))::double precision AS h " +
			"FROM readings WHERE device_id = $1 AND pv_w > 5 " +
			"AND ts >= now() - interval '14 days' " +
			"GROUP BY (ts + interval '7 hours')::date")
	if err != nil {
		return nil, err
	}
	if len(firstHours) >= 5 {
		avg := 0.0
		for _, h := range firstHours {
			avg += h
		}
		if avg/float64(len(firstHours)) < 6.5 {
			want = append(want, gamWant{"dawn_champion", 1})
		}
	}

	existing := map[string]int64{}
	{
		qrows, err := s.Pool.Query(ctx, "SELECT code, level FROM device_achievements WHERE device_id = $1", deviceID)
		if err != nil {
			return nil, err
		}
		for qrows.Next() {
			var code string
			var level int32
			if err := qrows.Scan(&code, &level); err != nil {
				qrows.Close()
				return nil, err
			}
			existing[code] = int64(level)
		}
		if err := qrows.Err(); err != nil {
			qrows.Close()
			return nil, err
		}
		qrows.Close()
	}
	levelOf := func(code string) int64 { return existing[code] }

	for _, w := range want {
		f := gamFam(w.code)
		stored := levelOf(w.code)
		var oldPrev int64
		for _, oc := range f.Old {
			lv, ok := existing[oc.Code]
			if ok && lv > oldPrev {
				oldPrev = lv
			}
		}
		prev := stored
		if oldPrev > prev {
			prev = oldPrev
		}
		target := w.level
		if prev > target {
			target = prev
		}
		if _, err := s.Pool.Exec(ctx,
			"INSERT INTO device_achievements (id, device_id, code, label, level) VALUES ($1,$2,$3,$4,$5) "+
				"ON CONFLICT (device_id, code) DO UPDATE SET level = EXCLUDED.level, label = EXCLUDED.label, "+
				"unlocked_at = CASE WHEN EXCLUDED.level > device_achievements.level THEN now() ELSE device_achievements.unlocked_at END",
			genID(), deviceID, w.code, gamBl(w.code), int32(target)); err != nil {
			return nil, err
		}
		if w.level > prev {
			var days int64
			for _, r := range f.Rewards[prev:w.level] {
				days += r
			}
			if days > 0 {
				if _, err := s.Pool.Exec(ctx,
					"UPDATE subscriptions SET expires_at = GREATEST(expires_at, now()) + make_interval(days => $2), "+
						"status = 'active', updated_at = now() "+
						"WHERE device_id = $1 AND status <> 'revoked'", deviceID, int32(days)); err != nil {
					return nil, err
				}
			}
			earned = append(earned, Obj{"code": w.code, "label": gamBl(w.code), "level": w.level, "rewardDays": days})
		}
	}
	return earned, nil
}

// Daftar lencana yang sudah diraih (format keluarga saja) untuk tampilan UI.
func listBadges(ctx context.Context, s *AppState, deviceID string) ([]any, error) {
	qrows, err := s.Pool.Query(ctx,
		"SELECT code, label, unlocked_at, level FROM device_achievements WHERE device_id = $1 ORDER BY unlocked_at ASC", deviceID)
	if err != nil {
		return nil, err
	}
	defer qrows.Close()
	out := []any{}
	for qrows.Next() {
		var code, label string
		var at time.Time
		var level int32
		if err := qrows.Scan(&code, &label, &at, &level); err != nil {
			return nil, err
		}
		known := false
		for _, bl := range badgeLabels {
			if bl[0] == code {
				known = true
				break
			}
		}
		if !known {
			continue
		}
		lbl := gamBl(code)
		if lbl == "" {
			lbl = label
		}
		out = append(out, Obj{
			"code": code, "label": lbl, "unlockedAt": iso(at), "level": level,
			"rewardDays": badgeRewardDays(code, int64(level)),
		})
	}
	if err := qrows.Err(); err != nil {
		return nil, err
	}
	return out, nil
}
