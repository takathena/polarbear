// Router API — semua endpoint port dari versi Rust dengan path & bentuk JSON identik.
package main

import (
	"net/http"
	"time"
)

func adapt(s *AppState, fn HandlerFunc) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		if r.Body != nil {
			r.Body = http.MaxBytesReader(w, r.Body, 4*1024*1024)
		}
		res, ae := fn(s, r)
		if ae != nil {
			writeApiError(w, ae)
			return
		}
		if res == nil {
			res = resOk(Obj{})
		}
		for k, vs := range res.Header {
			for _, v := range vs {
				w.Header().Add(k, v)
			}
		}
		status := res.Status
		if status == 0 {
			status = http.StatusOK
		}
		switch body := res.Body.(type) {
		case []byte:
			ct := res.ContentType
			if ct == "" {
				ct = "application/octet-stream"
			}
			w.Header().Set("Content-Type", ct)
			w.WriteHeader(status)
			_, _ = w.Write(body)
		case string:
			ct := res.ContentType
			if ct == "" {
				ct = "text/plain; charset=utf-8"
			}
			w.Header().Set("Content-Type", ct)
			w.WriteHeader(status)
			_, _ = w.Write([]byte(body))
		default:
			writeJSON(w, status, body)
		}
	}
}

func corsMiddleware(next http.Handler, origin string) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if origin == "*" {
			w.Header().Set("Access-Control-Allow-Origin", "*")
			w.Header().Set("Access-Control-Allow-Methods", "GET, POST, PATCH, DELETE, OPTIONS")
			w.Header().Set("Access-Control-Allow-Headers", "*")
		} else if origin != "" {
			w.Header().Set("Access-Control-Allow-Origin", origin)
			w.Header().Set("Access-Control-Allow-Methods", "GET, POST, PATCH, DELETE, OPTIONS")
			w.Header().Set("Access-Control-Allow-Headers", "*")
			w.Header().Set("Access-Control-Allow-Credentials", "true")
			w.Header().Add("Vary", "Origin")
		}
		if r.Method == http.MethodOptions && origin != "" {
			w.WriteHeader(http.StatusOK)
			return
		}
		next.ServeHTTP(w, r)
	})
}

func buildRouter(s *AppState) http.Handler {
	mux := http.NewServeMux()
	h := func(fn HandlerFunc) http.HandlerFunc { return adapt(s, fn) }

	mux.HandleFunc("POST /api/ingest", h(ingestHandler))
	mux.HandleFunc("GET /api/device/config", h(deviceConfigHandler))
	mux.HandleFunc("POST /api/auth/login", h(loginHandler))
	mux.HandleFunc("POST /api/auth/logout", h(logoutHandler))
	mux.HandleFunc("GET /api/auth/me", h(meHandler))
	mux.HandleFunc("GET /api/meta", h(getMetaHandler))
	mux.HandleFunc("GET /api/geocode", h(geocodeRouteHandler))
	mux.HandleFunc("GET /api/devices", h(listDevicesHandler))
	mux.HandleFunc("GET /api/dashboard", h(dashboardHandler))
	mux.HandleFunc("GET /api/reports", h(getReportsHandler))
	mux.HandleFunc("GET /api/export", h(exportCsvHandler))
	mux.HandleFunc("GET /api/alerts", h(listAlertsHandler))
	mux.HandleFunc("POST /api/alerts", h(postAlertsHandler))
	mux.HandleFunc("POST /api/settings", h(queueSettingHandler))
	mux.HandleFunc("GET /api/device-settings", h(getDeviceSettingsHandler))
	mux.HandleFunc("POST /api/device-location", h(deviceLocationHandler))
	mux.HandleFunc("POST /api/device-image", h(deviceImageHandler))
	mux.HandleFunc("PATCH /api/me", h(patchMeHandler))
	mux.HandleFunc("POST /api/me/password", h(changePasswordHandler))
	mux.HandleFunc("GET /api/admin", h(getAdminHandler))
	mux.HandleFunc("POST /api/admin", h(postAdminHandler))
	mux.HandleFunc("GET /api/plans", h(getPlansHandler))
	mux.HandleFunc("POST /api/admin/plans", h(adminUpdatePlanHandler))
	mux.HandleFunc("GET /api/admin/profiles", h(getAdminProfilesHandler))
	mux.HandleFunc("GET /api/admin/payments", h(adminPaymentsHandler))
	mux.HandleFunc("GET /api/health", h(healthHandler))
	mux.HandleFunc("GET /api", h(apiIndexHandler))
	// fitur v1.1 tahap 1-3
	mux.HandleFunc("GET /api/notification-prefs", h(getNotificationPrefsHandler))
	mux.HandleFunc("POST /api/notification-prefs", h(postNotificationPrefsHandler))
	mux.HandleFunc("GET /api/admin/stats", h(adminStatsHandler))
	mux.HandleFunc("GET /api/admin/users", h(adminUsersHandler))
	mux.HandleFunc("POST /api/admin/users", h(postAdminUsersHandler))
	mux.HandleFunc("POST /api/admin/impersonate", h(impersonateStartHandler))
	mux.HandleFunc("POST /api/admin/impersonate-stop", h(impersonateStopHandler))
	mux.HandleFunc("GET /api/compare", h(getCompareHandler))
	mux.HandleFunc("GET /api/goals", h(getGoalsHandler))
	mux.HandleFunc("POST /api/goals", h(postGoalsHandler))
	mux.HandleFunc("GET /api/goals/year", h(getGoalsYearHandler))
	mux.HandleFunc("GET /api/achievements", h(getAchievementsHandler))
	mux.HandleFunc("GET /api/admin/coupons", h(getCouponsHandler))
	mux.HandleFunc("POST /api/admin/coupons", h(postCouponsHandler))
	mux.HandleFunc("GET /api/admin/broadcast", h(getBroadcastHandler))
	mux.HandleFunc("POST /api/admin/broadcast", h(postBroadcastHandler))
	mux.HandleFunc("GET /api/report", h(getReportHandler))
	mux.HandleFunc("POST /api/report/send", h(postReportSendHandler))
	mux.HandleFunc("GET /api/share-links", h(getShareLinksHandler))
	mux.HandleFunc("POST /api/share-links", h(postShareLinksHandler))
	mux.HandleFunc("GET /api/share/{token}", h(publicShareHandler))
	mux.HandleFunc("GET /api/groups", h(getGroupsHandler))
	mux.HandleFunc("POST /api/groups", h(postGroupsHandler))
	mux.HandleFunc("GET /api/groups/dashboard", h(groupDashboardHandler))
	mux.HandleFunc("GET /api/telegram/link", h(getTelegramLinkHandler))
	mux.HandleFunc("POST /api/telegram/link", h(postTelegramLinkHandler))
	mux.HandleFunc("DELETE /api/telegram/link", h(deleteTelegramLinkHandler))
	mux.HandleFunc("POST /api/telegram/simulate", h(postTelegramSimulateHandler))
	mux.HandleFunc("GET /api/api-keys", h(getApiKeysHandler))
	mux.HandleFunc("POST /api/api-keys", h(postApiKeysHandler))
	mux.HandleFunc("GET /api/webhooks", h(getWebhooksHandler))
	mux.HandleFunc("POST /api/webhooks", h(postWebhooksHandler))
	mux.HandleFunc("GET /api/v1/status", h(v1StatusHandler))
	mux.HandleFunc("GET /api/v1/daily", h(v1DailyHandler))
	mux.HandleFunc("GET /api/v1/readings", h(v1ReadingsHandler))
	mux.HandleFunc("POST /api/admin/jobs/run", h(adminJobsRunHandler))
	mux.HandleFunc("POST /api/webhook-echo/{nonce}", h(webhookEchoPostHandler))
	mux.HandleFunc("GET /api/webhook-echo/{nonce}", h(webhookEchoGetHandler))

	var handler http.Handler = mux
	if s.Cfg.CorsOrigin != "" {
		handler = corsMiddleware(mux, s.Cfg.CorsOrigin)
	}
	return handler
}

func healthHandler(s *AppState, r *http.Request) (*Res, *ApiError) {
	dbOK := s.Pool.Ping(r.Context()) == nil
	s.mu.Lock()
	lastTick := s.LastJobTickMs
	s.mu.Unlock()
	jobs := "enabled"
	if !s.Cfg.JobsEnabled {
		jobs = "disabled"
	}
	db := "up"
	if !dbOK {
		db = "down"
	}
	var lastTickAny any
	if lastTick > 0 {
		lastTickAny = iso(time.UnixMilli(lastTick).UTC())
	} else {
		lastTickAny = nil
	}
	return resOk(Obj{
		"ok":          dbOK,
		"service":     "polarbear",
		"version":     "2.1.0-rust",
		"db":          db,
		"time":        iso(time.Now().UTC()),
		"jobs":        jobs,
		"lastJobTick": lastTickAny,
	}), nil
}

func apiIndexHandler(s *AppState, r *http.Request) (*Res, *ApiError) {
	return resOk(Obj{
		"service": "polarbear-server",
		"version": "2.1.0-rust",
		"docs":    "/docs/API.md",
	}), nil
}
