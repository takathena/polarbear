// GET /api/meta, GET /api/geocode, POST /api/device-location, POST /api/device-image — port dari meta.rs.
package main

import (
	"bytes"
	"encoding/json"
	"fmt"
	"net/http"
	"strconv"
	"strings"

	"github.com/jackc/pgx/v5"
)

// metaParseJSON: serde_json::from_str::<Value>(s).unwrap_or(fallback)
func metaParseJSON(s string, fallback any) any {
	dec := json.NewDecoder(bytes.NewReader([]byte(s)))
	dec.UseNumber()
	var v any
	if err := dec.Decode(&v); err != nil {
		return fallback
	}
	return v
}

// metaF64Display: Rust f64 Display `{}` (230.0 -> "230").
func metaF64Display(v float64) string { return strconv.FormatFloat(v, 'f', -1, 64) }

// metaDebugOptStr: Rust `format!("{:?}", Option<String>)` -> `Some("x")` / `None`.
func metaDebugOptStr(p *string) string {
	if p == nil {
		return "None"
	}
	return fmt.Sprintf("Some(%s)", strconv.Quote(*p))
}

func metaActorStr(user *AuthUser) string {
	if user.Role == "admin" {
		return "admin"
	}
	return fmt.Sprintf("client:%s", user.Email)
}

// GET /api/meta
func getMetaHandler(s *AppState, r *http.Request) (*Res, *ApiError) {
	user, e := requireAuth(s, r)
	if e != nil {
		return nil, e
	}
	isAdmin := user.Role == "admin"
	ctx := r.Context()

	type metaProfile struct {
		key, vendor, model string
		description        *string
		writableJSON       string
		metricsJSON        string
	}
	profiles := []metaProfile{}
	{
		rows, qerr := s.Pool.Query(ctx, "SELECT key, vendor, model, description, writable_json, metrics_json FROM profiles ORDER BY key ASC")
		if qerr != nil {
			return nil, errDB(qerr)
		}
		defer rows.Close()
		for rows.Next() {
			var p metaProfile
			if serr := rows.Scan(&p.key, &p.vendor, &p.model, &p.description, &p.writableJSON, &p.metricsJSON); serr != nil {
				return nil, errDB(serr)
			}
			profiles = append(profiles, p)
		}
		if err := rows.Err(); err != nil {
			return nil, errDB(err)
		}
	}

	settingsMap := map[string]string{}
	{
		rows, qerr := s.Pool.Query(ctx, "SELECT key, value FROM app_settings")
		if qerr != nil {
			return nil, errDB(qerr)
		}
		defer rows.Close()
		for rows.Next() {
			var k, v string
			if serr := rows.Scan(&k, &v); serr != nil {
				return nil, errDB(serr)
			}
			settingsMap[k] = v
		}
		if err := rows.Err(); err != nil {
			return nil, errDB(err)
		}
	}

	users := []any{}
	if isAdmin {
		rows, qerr := s.Pool.Query(ctx,
			"SELECT id, name, email, role, is_active, rate_rp_per_kwh, locale, telegram_enabled, (bot_token IS NOT NULL) FROM users ORDER BY created_at ASC")
		if qerr != nil {
			return nil, errDB(qerr)
		}
		defer rows.Close()
		for rows.Next() {
			var id, name, email, role, locale string
			var isActive, tgEnabled, hasBot bool
			var rate float64
			if serr := rows.Scan(&id, &name, &email, &role, &isActive, &rate, &locale, &tgEnabled, &hasBot); serr != nil {
				return nil, errDB(serr)
			}
			users = append(users, Obj{
				"id": id, "name": name, "email": email, "role": role, "isActive": isActive,
				"rateRpPerKwh": rate, "locale": locale, "telegramEnabled": tgEnabled, "hasBot": hasBot,
			})
		}
		if err := rows.Err(); err != nil {
			return nil, errDB(err)
		}
	}

	// lokasi device (untuk panel cuaca client)
	type metaLoc struct {
		id, name string
		lat, lon *float64
		location *string
	}
	locs := []metaLoc{}
	{
		var rows pgx.Rows
		var qerr error
		if isAdmin {
			rows, qerr = s.Pool.Query(ctx, "SELECT id, name, lat, lon, location FROM devices")
		} else {
			rows, qerr = s.Pool.Query(ctx, "SELECT id, name, lat, lon, location FROM devices WHERE owner_user_id = $1", user.ID)
		}
		if qerr != nil {
			return nil, errDB(qerr)
		}
		defer rows.Close()
		for rows.Next() {
			var l metaLoc
			if serr := rows.Scan(&l.id, &l.name, &l.lat, &l.lon, &l.location); serr != nil {
				return nil, errDB(serr)
			}
			locs = append(locs, l)
		}
		if err := rows.Err(); err != nil {
			return nil, errDB(err)
		}
	}

	profilesOut := []any{}
	for _, p := range profiles {
		profilesOut = append(profilesOut, Obj{
			"key": p.key, "vendor": p.vendor, "model": p.model, "description": p.description,
			"writable": metaParseJSON(p.writableJSON, []any{}),
			"metrics":  metaParseJSON(p.metricsJSON, []any{}),
		})
	}
	locsOut := []any{}
	for _, l := range locs {
		locsOut = append(locsOut, Obj{
			"id": l.id, "name": l.name, "lat": l.lat, "lon": l.lon, "location": l.location,
		})
	}

	return resOk(Obj{
		"user":     user,
		"users":    users,
		"profiles": profilesOut,
		"appSettings": Obj{
			"server_url":         settingsMap["server_url"],
			"weather_thresholds": settingsMap["weather_thresholds"],
			"admin_whatsapp":     settingsMap["admin_whatsapp"],
		},
		"locations": locsOut,
	}), nil
}

// GET /api/geocode?q=
func geocodeRouteHandler(s *AppState, r *http.Request) (*Res, *ApiError) {
	if _, e := requireAuth(s, r); e != nil {
		return nil, e
	}
	qtext := r.URL.Query().Get("q")
	if len(strings.TrimSpace(qtext)) < 2 {
		return resOk(Obj{"results": []any{}}), nil
	}
	// Cross-module (weather.go): geocode(s, q) Obj  — Rust: crate::weather::geocode(&state, qtext.trim())
	return resOk(geocode(s, strings.TrimSpace(qtext))), nil
}

// POST /api/device-location — pemilik device atau admin (F-8)
func deviceLocationHandler(s *AppState, r *http.Request) (*Res, *ApiError) {
	user, e := requireAuthWritable(s, r)
	if e != nil {
		return nil, e
	}
	b, _ := decodeObj(r)
	deviceID := jStr(b, "deviceId")
	label := jStrPtr(b, "label")
	lat, latOk := jFloat(b, "lat")
	lon, lonOk := jFloat(b, "lon")
	if deviceID == "" || !latOk || !lonOk {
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

	lk := locKey(lat, lon)
	var labelAny any
	if label != nil && *label != "" {
		labelAny = *label
	}
	if _, err := s.Pool.Exec(ctx, "UPDATE devices SET location = $2, lat = $3, lon = $4, loc_key = $5 WHERE id = $1", deviceID, labelAny, lat, lon, lk); err != nil {
		return nil, errDB(err)
	}

	// Cross-module (weather.go): refreshWeather(s, locKey) bool — Rust: crate::weather::refresh_weather(&state, &lk)
	ok := refreshWeather(s, lk)

	newVal := fmt.Sprintf("%s (%s,%s)", metaDebugOptStr(label), metaF64Display(lat), metaF64Display(lon))
	detail := "fetch cuaca gagal — pakai data lama"
	if ok {
		detail = "cuaca disinkronkan"
	}
	audit(ctx, s.Pool, AuditEntry{
		DeviceID: &deviceID,
		UserID:   &user.ID,
		Actor:    metaActorStr(user),
		Action:   "device_location",
		Target:   &device.Name,
		NewVal:   &newVal,
		Detail:   &detail,
	})

	return resOk(Obj{"ok": true, "weatherUpdated": ok, "locKey": lk}), nil
}

// POST /api/device-image {deviceId, imageUrl} — pemilik device atau admin.
// URL kosong menghapus foto (kartu kembali ke ilustrasi bawaan).
func deviceImageHandler(s *AppState, r *http.Request) (*Res, *ApiError) {
	user, e := requireAuthWritable(s, r)
	if e != nil {
		return nil, e
	}
	b, _ := decodeObj(r)
	deviceID := jStr(b, "deviceId")
	raw := strings.TrimSpace(jStr(b, "imageUrl"))
	if deviceID == "" || len(raw) > 800 {
		return nil, errBad("missing_fields")
	}
	var imageURL *string
	if raw == "" {
		imageURL = nil
	} else if strings.HasPrefix(raw, "http://") || strings.HasPrefix(raw, "https://") {
		v := raw
		imageURL = &v
	} else {
		return nil, errBad("invalid_image_url")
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

	if _, err := s.Pool.Exec(ctx, "UPDATE devices SET image_url = $2 WHERE id = $1", deviceID, strPtrVal(imageURL)); err != nil {
		return nil, errDB(err)
	}

	newVal := "(dihapus)"
	if imageURL != nil {
		newVal = *imageURL
	}
	audit(ctx, s.Pool, AuditEntry{
		DeviceID: &deviceID,
		UserID:   &user.ID,
		Actor:    metaActorStr(user),
		Action:   "device_image",
		Target:   &device.Name,
		NewVal:   &newVal,
	})

	return resOk(Obj{"ok": true, "imageUrl": imageURL}), nil
}
