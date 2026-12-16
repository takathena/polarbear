// Paket harga (Fase 0) — dibaca halaman Langganan dan wizard onboarding,
// serta dapat diubah admin tanpa deploy ulang. Port dari plans.rs.
package main

import (
	"encoding/json"
	"fmt"
	"math"
	"net/http"
	"strconv"
	"strings"
	"time"

	"github.com/jackc/pgx/v5"
)

type plnPlanRow struct {
	Key           string
	LabelID       string
	LabelEn       string
	Days          int32
	PriceRp       float64
	BaseMonthlyRp float64
	DiscountPct   float64
	IsTrial       bool
	Active        bool
	SortOrder     int32
}

func (p *plnPlanRow) toJSON() Obj {
	return Obj{
		"key":           p.Key,
		"labelId":       p.LabelID,
		"labelEn":       p.LabelEn,
		"days":          p.Days,
		"priceRp":       p.PriceRp,
		"baseMonthlyRp": p.BaseMonthlyRp,
		"discountPct":   p.DiscountPct,
		"isTrial":       p.IsTrial,
		"active":        p.Active,
		"sortOrder":     p.SortOrder,
	}
}

// plnF64Display: Rust f64 Display `{}` (230.0 -> "230").
func plnF64Display(v float64) string { return strconv.FormatFloat(v, 'f', -1, 64) }

// plnAsI64: serde_json Value::as_i64 — hanya integer asli.
func plnAsI64(b Obj, key string) (int64, bool) {
	switch v := b[key].(type) {
	case json.Number:
		i, err := v.Int64()
		return i, err == nil
	case float64:
		return 0, false
	case int64:
		return v, true
	case int:
		return int64(v), true
	}
	return 0, false
}

func plnTrimmedOr(b Obj, key, fallback string) string {
	if p := jStrPtr(b, key); p != nil {
		if t := strings.TrimSpace(*p); t != "" {
			return t
		}
	}
	return fallback
}

func plnFiniteOr(b Obj, key string, fallback float64) float64 {
	if f, ok := jFloat(b, key); ok && !math.IsNaN(f) && !math.IsInf(f, 0) {
		return f
	}
	return fallback
}

func plnLoadPlans(s *AppState, r *http.Request) ([]plnPlanRow, *ApiError) {
	rows, err := s.Pool.Query(r.Context(),
		"SELECT key, label_id, label_en, days, price_rp, base_monthly_rp, discount_pct, is_trial, active, sort_order FROM plans ORDER BY sort_order ASC, key ASC")
	if err != nil {
		return nil, errDB(err)
	}
	defer rows.Close()
	plans := []plnPlanRow{}
	for rows.Next() {
		var p plnPlanRow
		if serr := rows.Scan(&p.Key, &p.LabelID, &p.LabelEn, &p.Days, &p.PriceRp, &p.BaseMonthlyRp, &p.DiscountPct, &p.IsTrial, &p.Active, &p.SortOrder); serr != nil {
			return nil, errDB(serr)
		}
		plans = append(plans, p)
	}
	if err := rows.Err(); err != nil {
		return nil, errDB(err)
	}
	return plans, nil
}

// GET /api/plans — daftar paket untuk halaman langganan/onboarding.
func getPlansHandler(s *AppState, r *http.Request) (*Res, *ApiError) {
	if _, e := requireAuth(s, r); e != nil {
		return nil, e
	}
	ctx := r.Context()

	plans, e := plnLoadPlans(s, r)
	if e != nil {
		return nil, e
	}
	var adminWhatsapp *string
	err := s.Pool.QueryRow(ctx, "SELECT value FROM app_settings WHERE key = 'admin_whatsapp'").Scan(&adminWhatsapp)
	if err != nil && err != pgx.ErrNoRows {
		return nil, errDB(err)
	}
	wa := ""
	if adminWhatsapp != nil {
		wa = *adminWhatsapp
	}

	out := []any{}
	for i := range plans {
		out = append(out, plans[i].toJSON())
	}
	return resOk(Obj{"plans": out, "adminWhatsapp": wa}), nil
}

// POST /api/admin/plans — ubah satu paket.
func adminUpdatePlanHandler(s *AppState, r *http.Request) (*Res, *ApiError) {
	admin, e := requireAdmin(s, r)
	if e != nil {
		return nil, e
	}
	b, _ := decodeObj(r)
	ctx := r.Context()

	keyPtr := jStrPtr(b, "key")
	key := ""
	if keyPtr != nil {
		key = strings.TrimSpace(*keyPtr)
	}
	if key == "" {
		return nil, errBad("missing_key")
	}

	type plnCurrent struct {
		labelID, labelEn       string
		days                   int32
		priceRp, baseMonthlyRp float64
		discountPct            float64
		isTrial, active        bool
		sortOrder              int32
	}
	var cur plnCurrent
	err := s.Pool.QueryRow(ctx,
		"SELECT label_id, label_en, days, price_rp, base_monthly_rp, discount_pct, is_trial, active, sort_order FROM plans WHERE key = $1", key).
		Scan(&cur.labelID, &cur.labelEn, &cur.days, &cur.priceRp, &cur.baseMonthlyRp, &cur.discountPct, &cur.isTrial, &cur.active, &cur.sortOrder)
	if err == pgx.ErrNoRows {
		return nil, errNotFound()
	}
	if err != nil {
		return nil, errDB(err)
	}

	labelID := plnTrimmedOr(b, "labelId", cur.labelID)
	labelEn := plnTrimmedOr(b, "labelEn", cur.labelEn)
	days := int64(cur.days)
	if v, ok := plnAsI64(b, "days"); ok {
		days = v
	}
	if days < 1 || days > 3650 {
		return nil, errBad("bad_days").with("detail", "days harus 1..3650")
	}
	priceRp := plnFiniteOr(b, "priceRp", cur.priceRp)
	baseMonthlyRp := plnFiniteOr(b, "baseMonthlyRp", cur.baseMonthlyRp)
	discountPct := plnFiniteOr(b, "discountPct", cur.discountPct)
	if priceRp < 0.0 || baseMonthlyRp < 0.0 || discountPct < 0.0 || discountPct > 100.0 {
		return nil, errBad("bad_price").with("detail", "harga tidak boleh negatif, diskon 0..100")
	}
	active := cur.active
	if v := jBoolPtr(b, "active"); v != nil {
		active = *v
	}
	sortOrder := cur.sortOrder
	if v, ok := plnAsI64(b, "sortOrder"); ok {
		if v < -1000 {
			v = -1000
		}
		if v > 1000 {
			v = 1000
		}
		sortOrder = int32(v)
	}

	if _, err := s.Pool.Exec(ctx,
		"UPDATE plans SET label_id = $2, label_en = $3, days = $4, price_rp = $5, base_monthly_rp = $6, discount_pct = $7, active = $8, sort_order = $9, updated_at = now() WHERE key = $1",
		key, labelID, labelEn, int32(days), priceRp, baseMonthlyRp, discountPct, active, sortOrder); err != nil {
		return nil, errDB(err)
	}

	oldVal := fmt.Sprintf("%s|%s|%d|%s|%s|%s|%s",
		cur.labelID, cur.labelEn, cur.days, plnF64Display(cur.priceRp), plnF64Display(cur.baseMonthlyRp), plnF64Display(cur.discountPct), strconv.FormatBool(cur.active))
	newVal := fmt.Sprintf("%s|%s|%d|%s|%s|%s|%s",
		labelID, labelEn, days, plnF64Display(priceRp), plnF64Display(baseMonthlyRp), plnF64Display(discountPct), strconv.FormatBool(active))
	detail := "harga paket diubah dari panel admin"
	status := "ok"
	audit(ctx, s.Pool, AuditEntry{
		DeviceID: nil,
		UserID:   &admin.ID,
		Actor:    fmt.Sprintf("admin:%s", admin.Email),
		Action:   "plan_update",
		Target:   &key,
		OldVal:   &oldVal,
		NewVal:   &newVal,
		Status:   &status,
		Detail:   &detail,
	})

	plan := plnPlanRow{
		Key:           key,
		LabelID:       labelID,
		LabelEn:       labelEn,
		Days:          int32(days),
		PriceRp:       priceRp,
		BaseMonthlyRp: baseMonthlyRp,
		DiscountPct:   discountPct,
		IsTrial:       cur.isTrial,
		Active:        active,
		SortOrder:     sortOrder,
	}
	return resOk(Obj{"ok": true, "plan": plan.toJSON()}), nil
}

// GET /api/admin/payments — riwayat pembayaran manual.
func adminPaymentsHandler(s *AppState, r *http.Request) (*Res, *ApiError) {
	if _, e := requireAdmin(s, r); e != nil {
		return nil, e
	}
	ctx := r.Context()

	type plnPaymentRow struct {
		id, deviceID, deviceName, plan, method string
		amountRp                               float64
		note                                   *string
		paidAt                                 time.Time
		recordedBy                             string
	}
	rowsOut := []plnPaymentRow{}
	rows, err := s.Pool.Query(ctx,
		"SELECT p.id, p.device_id, d.name, p.plan, p.amount_rp, p.method, p.note, p.paid_at, p.recorded_by FROM payments p JOIN devices d ON d.id = p.device_id ORDER BY p.paid_at DESC LIMIT 200")
	if err != nil {
		return nil, errDB(err)
	}
	defer rows.Close()
	for rows.Next() {
		var row plnPaymentRow
		if serr := rows.Scan(&row.id, &row.deviceID, &row.deviceName, &row.plan, &row.amountRp, &row.method, &row.note, &row.paidAt, &row.recordedBy); serr != nil {
			return nil, errDB(serr)
		}
		rowsOut = append(rowsOut, row)
	}
	if err := rows.Err(); err != nil {
		return nil, errDB(err)
	}

	var totalThisMonth float64
	if err := s.Pool.QueryRow(ctx,
		"SELECT COALESCE(SUM(amount_rp),0) FROM payments WHERE paid_at >= date_trunc('month', now())").Scan(&totalThisMonth); err != nil {
		return nil, errDB(err)
	}

	payments := []any{}
	for _, row := range rowsOut {
		payments = append(payments, Obj{
			"id":         row.id,
			"deviceId":   row.deviceID,
			"deviceName": row.deviceName,
			"plan":       row.plan,
			"amountRp":   row.amountRp,
			"method":     row.method,
			"note":       row.note,
			"paidAt":     iso(row.paidAt),
			"recordedBy": row.recordedBy,
		})
	}
	return resOk(Obj{
		"totalThisMonth": totalThisMonth,
		"payments":       payments,
	}), nil
}
