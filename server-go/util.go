// Util umum: ID, waktu WIB, pembulatan gaya JS, format angka, helper DB & pointer.
package main

import (
	"context"
	"crypto/rand"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"math"
	"strconv"
	"strings"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
)

func genID() string {
	ms := time.Now().UnixMilli()
	b := make([]byte, 6)
	rand.Read(b)
	return fmt.Sprintf("c%x%s", ms, hex.EncodeToString(b))
}

func genSessionToken() string {
	b := make([]byte, 32)
	rand.Read(b)
	return hex.EncodeToString(b)
}

// Math.round gaya JS (round half toward +infinity) — dipakai agar angka
// identik dengan versi Node sebelumnya.
func jsRound(v float64) float64 {
	if math.IsInf(v, 0) || math.IsNaN(v) {
		return v
	}
	return math.Floor(v + 0.5)
}

// Pembulatan 2 desimal hanya saat TAMPIL (perbaikan P0-1 — tidak di jalur simpan).
func round2(v float64) float64 {
	return jsRound(v*100.0) / 100.0
}

// Pastikan angka finite untuk serialisasi JSON (NaN/inf tidak valid di JSON).
func fin(v float64) float64 {
	if math.IsInf(v, 0) || math.IsNaN(v) {
		return 0
	}
	return v
}

// ISO string dengan milidetik + "Z" — identik dengan Date.toISOString().
func iso(t time.Time) string {
	return t.UTC().Format("2006-01-02T15:04:05.000Z")
}

func jakartaDayString(t time.Time) string {
	return t.UTC().Add(7 * time.Hour).Format("2006-01-02")
}

// Tanggal WIB hari ini sebagai time.Time UTC tengah malam.
func jakartaDateOf(t time.Time) time.Time {
	wib := t.UTC().Add(7 * time.Hour)
	return time.Date(wib.Year(), wib.Month(), wib.Day(), 0, 0, 0, 0, time.UTC)
}

func jakartaToday() time.Time {
	return jakartaDateOf(time.Now())
}

// Awal hari WIB sebagai instant UTC.
func startOfJakartaDay(day time.Time) time.Time {
	midnight := time.Date(day.Year(), day.Month(), day.Day(), 0, 0, 0, 0, time.UTC)
	return midnight.Add(-7 * time.Hour)
}

func parseDate(s string) (time.Time, error) {
	return time.Parse("2006-01-02", s)
}

func currentJakartaMonth(t time.Time) string {
	return jakartaDayString(t)[:7]
}

// Jam-of-day WIB dalam pecahan (jam + menit/60).
func jakartaHourF64(t time.Time) float64 {
	s := t.UTC().Add(7 * time.Hour)
	return float64(s.Hour()) + float64(s.Minute())/60.0
}

func waktuWIB() string {
	return time.Now().UTC().Add(7 * time.Hour).Format("15:04")
}

func parseYearMonth(month string) (int, int) {
	y, m := 2026, 1
	if len(month) >= 7 {
		if v, err := strconv.Atoi(month[0:4]); err == nil {
			y = v
		}
		if v, err := strconv.Atoi(month[5:7]); err == nil {
			m = v
		}
	}
	return y, m
}

func monthBounds(month string) (time.Time, time.Time) {
	y, m := parseYearMonth(month)
	if m < 1 || m > 12 {
		start := jakartaToday()
		return start, start.AddDate(0, 1, 0)
	}
	start := time.Date(y, time.Month(m), 1, 0, 0, 0, 0, time.UTC)
	return start, start.AddDate(0, 1, 0)
}

func prevMonthStr(month string) string {
	y, m := parseYearMonth(month)
	if m <= 1 || m > 12 {
		return time.Date(y-1, 12, 1, 0, 0, 0, 0, time.UTC).Format("2006-01")
	}
	return time.Date(y, time.Month(m-1), 1, 0, 0, 0, 0, time.UTC).Format("2006-01")
}

func lastMonthStr() string {
	return prevMonthStr(currentJakartaMonth(time.Now().UTC()))
}

// locKey cuaca — kompatibel `lat.toFixed(2)+","+lon.toFixed(2)` JS.
func locKey(lat, lon float64) string {
	return fmt.Sprintf("%.2f,%.2f", lat, lon)
}

func nowMs() int64 { return time.Now().UnixMilli() }

func strPtr(s string) *string { return &s }

func ptrVal[T any](p *T) any {
	if p == nil {
		return nil
	}
	return *p
}

func clamp[T ~int64 | ~float64](v, lo, hi T) T {
	if v < lo {
		return lo
	}
	if v > hi {
		return hi
	}
	return v
}

func fmtF64(v float64) string {
	if math.IsNaN(v) {
		return "NaN"
	}
	if math.IsInf(v, 1) {
		return "inf"
	}
	if math.IsInf(v, -1) {
		return "-inf"
	}
	return strconv.FormatFloat(v, 'f', -1, 64)
}

func fmtF64Float(v float64) string {
	s := strconv.FormatFloat(v, 'g', -1, 64)
	if !strings.ContainsAny(s, ".eEnN") {
		s += ".0"
	}
	return s
}

func fmtKwh(v float64) string {
	return strings.ReplaceAll(fmt.Sprintf("%.1f", v), ".", ",")
}

func parseObjText(s string) Obj {
	var m Obj
	if err := json.Unmarshal([]byte(s), &m); err != nil || m == nil {
		return Obj{}
	}
	return m
}

func queryStrPtr(ctx context.Context, pool *pgxpool.Pool, query string, args ...any) (*string, error) {
	var v *string
	err := pool.QueryRow(ctx, query, args...).Scan(&v)
	if err == pgx.ErrNoRows {
		return nil, nil
	}
	return v, err
}

func queryCount(ctx context.Context, pool *pgxpool.Pool, query string, args ...any) (int64, error) {
	var n int64
	err := pool.QueryRow(ctx, query, args...).Scan(&n)
	return n, err
}

func unreadAlertCount(ctx context.Context, pool *pgxpool.Pool, admin bool, userID string) int64 {
	var unread int64
	if admin {
		_ = pool.QueryRow(ctx, "SELECT COUNT(1) FROM alerts WHERE read_at IS NULL").Scan(&unread)
	} else {
		_ = pool.QueryRow(ctx,
			"SELECT COUNT(1) FROM alerts a JOIN devices d ON d.id = a.device_id WHERE a.read_at IS NULL AND d.owner_user_id = $1",
			userID).Scan(&unread)
	}
	return unread
}
