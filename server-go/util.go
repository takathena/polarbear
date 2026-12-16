// Util umum: ID, waktu WIB, pembulatan gaya JS, loc_key cuaca.
package main

import (
	"crypto/rand"
	"encoding/hex"
	"fmt"
	"math"
	"time"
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

// Awal hari WIB sebagai instant UTC.
func startOfJakartaDay(day time.Time) time.Time {
	// day diambil sebagai tanggal UTC (00:00), digeser -7 jam.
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

// locKey cuaca — kompatibel `lat.toFixed(2)+","+lon.toFixed(2)` JS.
func locKey(lat, lon float64) string {
	return fmt.Sprintf("%.2f,%.2f", lat, lon)
}

func todayWIBString(t time.Time) string { return jakartaDayString(t) }

func nowMs() int64 { return time.Now().UnixMilli() }
