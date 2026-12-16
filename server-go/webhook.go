// C4 API Publik & Webhook (FEATURE-PLAN C4) — port 1:1 dari webhook.rs.
// - Enqueue kejadian → webhook_deliveries (hanya endpoint aktif milik user terkait)
// - Pengirim dengan retry backoff di job: 1m → 5m → 30m → 2h → 8h (maks 5 kali)
// - Tanda tangan HMAC-SHA256
// - Otentikasi /api/v1/* dengan X-API-Key (SHA-256 hash), rate limit 60/menit
package main

import (
	"bytes"
	"context"
	"crypto/hmac"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"io"
	"log"
	"net/http"
	"strings"
	"time"

	"github.com/jackc/pgx/v5"
)

// ---------- HMAC-SHA256 (RFC 2104) ----------

func whHmacSHA256Hex(key []byte, data []byte) string {
	mac := hmac.New(sha256.New, key)
	mac.Write(data)
	return hex.EncodeToString(mac.Sum(nil))
}

// hmacSHA256Hex — alias nama Rust (hmac_sha256_hex) untuk pemanggil lain.
var hmacSHA256Hex = whHmacSHA256Hex

// ---------- enqueue ----------

// whMarshalPayload mengubah payload Obj menjadi string JSON tanpa escape HTML
// (padanan serde_json Value::to_string).
func whMarshalPayload(payload Obj) string {
	var buf bytes.Buffer
	enc := json.NewEncoder(&buf)
	enc.SetEscapeHTML(false)
	if err := enc.Encode(payload); err != nil {
		return "{}"
	}
	return strings.TrimRight(buf.String(), "\n")
}

// whEnqueue memasukkan kejadian ke antrean webhook milik ownerUserID.
// (Rust: pub async fn enqueue(state, owner_user_id, event, payload))
func whEnqueue(ctx context.Context, s *AppState, ownerUserID, event string, payload Obj) {
	rows, err := s.Pool.Query(ctx,
		"SELECT id FROM webhook_endpoints WHERE user_id = $1 AND active = true AND (events LIKE $2 OR events LIKE '%*%')",
		ownerUserID, "%"+event+"%")
	if err != nil {
		log.Printf("webhook enqueue gagal: %v", err)
		return
	}
	var ids []string
	for rows.Next() {
		var id string
		if err := rows.Scan(&id); err == nil {
			ids = append(ids, id)
		}
	}
	rows.Close()
	if err := rows.Err(); err != nil {
		log.Printf("webhook enqueue gagal: %v", err)
		return
	}
	body := whMarshalPayload(payload)
	for _, id := range ids {
		_, _ = s.Pool.Exec(ctx,
			"INSERT INTO webhook_deliveries (id, endpoint_id, event, payload) VALUES ($1,$2,$3,$4)",
			genID(), id, event, body)
	}
}

// webhookEnqueue — alias untuk jobs.go (webhookEnqueue(ctx, s, owner, event, payload Obj)).
func webhookEnqueue(ctx context.Context, s *AppState, ownerUserID, event string, payload Obj) {
	whEnqueue(ctx, s, ownerUserID, event, payload)
}

// ---------- pengirim + retry ----------

type DeliverSummary struct {
	Tried     int
	Delivered int
	Failed    int
}

type whDeliverSummary = DeliverSummary

var whBackoffMin = [5]int64{1, 5, 30, 120, 480}

// whProcessPending mengirim antrean webhook yang jatuh tempo (maks 25 per panggilan).
// (Rust: pub async fn process_pending(state) -> DeliverSummary)
func whProcessPending(ctx context.Context, s *AppState) (DeliverSummary, error) {
	rows, err := s.Pool.Query(ctx,
		"SELECT wd.id, wd.event, wd.payload, we.url, we.secret, wd.attempts "+
			"FROM webhook_deliveries wd JOIN webhook_endpoints we ON we.id = wd.endpoint_id "+
			"WHERE wd.status = 'pending' AND wd.next_attempt_at <= now() ORDER BY wd.created_at ASC LIMIT 25")
	if err != nil {
		return DeliverSummary{}, err
	}
	type pendingRow struct {
		id, event, payload, url, secret string
		attempts                        int32
	}
	var items []pendingRow
	for rows.Next() {
		var it pendingRow
		if err := rows.Scan(&it.id, &it.event, &it.payload, &it.url, &it.secret, &it.attempts); err != nil {
			rows.Close()
			return DeliverSummary{}, err
		}
		items = append(items, it)
	}
	rows.Close()
	if err := rows.Err(); err != nil {
		return DeliverSummary{}, err
	}

	client := s.HTTP
	if client == nil {
		client = http.DefaultClient
	}
	out := DeliverSummary{}
	for _, it := range items {
		out.Tried++
		sig := whHmacSHA256Hex([]byte(it.secret), []byte(it.payload))
		attempt := it.attempts + 1

		reqCtx, cancel := context.WithTimeout(ctx, 8*time.Second)
		req, reqErr := http.NewRequestWithContext(reqCtx, http.MethodPost, it.url, strings.NewReader(it.payload))
		var resp *http.Response
		var sendErr error
		if reqErr != nil {
			sendErr = reqErr
		} else {
			req.Header.Set("X-PolarBear-Event", it.event)
			req.Header.Set("X-PolarBear-Signature", sig)
			req.Header.Set("Content-Type", "application/json")
			resp, sendErr = client.Do(req)
		}
		if sendErr == nil && resp != nil && resp.StatusCode >= 200 && resp.StatusCode < 300 {
			code := int32(resp.StatusCode)
			_, _ = io.Copy(io.Discard, resp.Body)
			resp.Body.Close()
			cancel()
			if _, err := s.Pool.Exec(ctx,
				"UPDATE webhook_deliveries SET status='delivered', attempts=$2, last_code=$3, last_error=NULL WHERE id=$1",
				it.id, attempt, code); err != nil {
				return DeliverSummary{}, err
			}
			out.Delivered++
			continue
		}
		if resp != nil {
			code := int32(resp.StatusCode)
			_, _ = io.Copy(io.Discard, resp.Body)
			resp.Body.Close()
			cancel()
			if err := whFinishOrRetry(ctx, s, it.id, attempt, &code, fmt.Sprintf("HTTP %d", code)); err != nil {
				return DeliverSummary{}, err
			}
			out.Failed++
			continue
		}
		cancel()
		if err := whFinishOrRetry(ctx, s, it.id, attempt, nil, sendErr.Error()); err != nil {
			return DeliverSummary{}, err
		}
		out.Failed++
	}
	return out, nil
}

// processPending — alias untuk jobs.go (processPending(ctx, s) (DeliverSummary, error)).
func processPending(ctx context.Context, s *AppState) (DeliverSummary, error) {
	return whProcessPending(ctx, s)
}

func whFinishOrRetry(ctx context.Context, s *AppState, id string, attempt int32, code *int32, errStr string) error {
	if attempt >= 5 {
		_, err := s.Pool.Exec(ctx,
			"UPDATE webhook_deliveries SET status='failed', attempts=$2, last_code=$3, last_error=$4 WHERE id=$1",
			id, attempt, code, errStr)
		return err
	}
	idx := int(attempt)
	if idx > len(whBackoffMin)-1 {
		idx = len(whBackoffMin) - 1
	}
	mins := whBackoffMin[idx]
	_, err := s.Pool.Exec(ctx,
		"UPDATE webhook_deliveries SET attempts=$2, last_code=$3, last_error=$4, "+
			"next_attempt_at = now() + ($5 || ' minutes')::interval WHERE id=$1",
		id, attempt, code, errStr, fmt.Sprintf("%d", mins))
	return err
}

// ---------- otentikasi API key untuk /api/v1/* ----------

type ApiKeyCtx struct {
	UserID    string
	DeviceIDs []string // kosong = semua device milik user
}

type whAPIKeyCtx = ApiKeyCtx

func (c *ApiKeyCtx) allowsDevice(deviceOwner *string, deviceID string) bool {
	contains := false
	for _, d := range c.DeviceIDs {
		if d == deviceID {
			contains = true
			break
		}
	}
	if len(c.DeviceIDs) > 0 && !contains {
		return false
	}
	return (deviceOwner != nil && *deviceOwner == c.UserID) || contains
}

const whAPIRatePerMin = 60

// whAuthenticateAPIKey memvalidasi header X-API-Key (hash SHA-256, rate limit 60/menit per kunci).
// (Rust: pub async fn authenticate_api_key(state, headers) -> ApiKeyCtx)
func whAuthenticateAPIKey(ctx context.Context, s *AppState, r *http.Request) (*ApiKeyCtx, *ApiError) {
	raw := strings.TrimSpace(r.Header.Get("X-API-Key"))
	if raw == "" {
		return nil, errUnauthorized()
	}
	hash := sha256Hex(raw)
	var keyID, userID, deviceIDsStr string
	var expiresAt, revokedAt *time.Time
	err := s.Pool.QueryRow(ctx,
		"SELECT id, user_id, device_ids, expires_at, revoked_at FROM api_keys WHERE key_hash = $1", hash).
		Scan(&keyID, &userID, &deviceIDsStr, &expiresAt, &revokedAt)
	if err == pgx.ErrNoRows {
		return nil, errUnauthorized()
	}
	if err != nil {
		return nil, errDB(err)
	}
	if revokedAt != nil {
		return nil, newApiError(http.StatusGone, "key_revoked")
	}
	if expiresAt != nil && expiresAt.Before(time.Now().UTC()) {
		return nil, newApiError(http.StatusGone, "key_expired")
	}
	// rate limit per kunci (in-memory, 60/menit)
	{
		nowMin := uint64(nowMs() / 60_000)
		s.mu.Lock()
		if s.APIRL == nil {
			s.APIRL = map[string]rlEntry{}
		}
		e, ok := s.APIRL[keyID]
		if !ok {
			e = rlEntry{Count: 0, Window: nowMin}
		}
		if e.Window != nowMin {
			e = rlEntry{Count: 0, Window: nowMin}
		}
		e.Count++
		s.APIRL[keyID] = e
		limited := e.Count > whAPIRatePerMin
		s.mu.Unlock()
		if limited {
			return nil, newApiError(http.StatusTooManyRequests, "rate_limited")
		}
	}
	_, _ = s.Pool.Exec(ctx, "UPDATE api_keys SET last_used_at = now() WHERE id = $1", keyID)
	ids := []string{}
	for _, part := range strings.Split(deviceIDsStr, ",") {
		if v := strings.TrimSpace(part); v != "" {
			ids = append(ids, v)
		}
	}
	return &ApiKeyCtx{UserID: userID, DeviceIDs: ids}, nil
}

// authenticateAPIKey — alias tanpa prefix.
func authenticateAPIKey(ctx context.Context, s *AppState, r *http.Request) (*ApiKeyCtx, *ApiError) {
	return whAuthenticateAPIKey(ctx, s, r)
}

// ---------- event standar ----------

const (
	whEvDeviceOffline = "device_offline"
	whEvSubExpired    = "subscription_expired"
	whEvDailyGoal     = "daily_goal"
)

// whPayloadDeviceOffline — contoh payload baku untuk event device_offline.
// (Rust: pub fn payload_device_offline(device_id, name, last_seen))
func whPayloadDeviceOffline(deviceID, name string, lastSeen *string) Obj {
	return Obj{
		"event":    whEvDeviceOffline,
		"time":     iso(time.Now().UTC()),
		"device":   deviceID,
		"name":     name,
		"lastSeen": lastSeen,
	}
}

// payloadDeviceOffline — alias untuk jobs.go.
func payloadDeviceOffline(deviceID, name string, lastSeen *string) Obj {
	return whPayloadDeviceOffline(deviceID, name, lastSeen)
}
