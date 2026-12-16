// Konfigurasi server — dibaca dari environment.
// P0-5: APP_SECRET TIDAK PUNYA fallback default — server menolak start bila kosong/lemah.
package main

import (
	"fmt"
	"os"
	"strconv"
	"strings"
)

type Config struct {
	DatabaseURL      string
	AppSecret        string
	ServerURL        string
	Port             int
	CookieSecure     bool
	JobsEnabled      bool
	IngestRatePerMin int
	CorsOrigin       string // kosong = CORS nonaktif
}

func configFromEnv() (*Config, error) {
	appSecret := os.Getenv("APP_SECRET")
	if appSecret == "" {
		return nil, fmt.Errorf("APP_SECRET tidak boleh kosong. Set env APP_SECRET (mis. `openssl rand -hex 32`). Tidak ada fallback default — perbaikan temuan P0-5.")
	}
	if len(appSecret) < 16 {
		return nil, fmt.Errorf("APP_SECRET terlalu pendek (min. 16 karakter). Gunakan `openssl rand -hex 32`.")
	}
	if strings.Contains(appSecret, "polarbear-default") {
		return nil, fmt.Errorf("APP_SECRET masih memakai nilai bawaan contoh. Ganti sekarang.")
	}
	databaseURL := os.Getenv("DATABASE_URL")
	if databaseURL == "" {
		return nil, fmt.Errorf("DATABASE_URL wajib diisi (postgres://user:pass@host:5432/db).")
	}
	if !strings.HasPrefix(databaseURL, "postgres://") && !strings.HasPrefix(databaseURL, "postgresql://") {
		return nil, fmt.Errorf("DATABASE_URL harus berupa URL PostgreSQL (postgres://...).")
	}
	cookieSecure := true
	if v, ok := os.LookupEnv("FORCE_INSECURE_COOKIE"); ok {
		cookieSecure = v != "1"
	}
	serverURL := os.Getenv("SERVER_URL")
	if serverURL == "" {
		serverURL = "http://localhost:3000"
	}
	port := 8080
	if v := os.Getenv("PORT"); v != "" {
		if n, err := strconv.Atoi(v); err == nil {
			port = n
		}
	}
	jobsEnabled := true
	if v, ok := os.LookupEnv("DISABLE_JOBS"); ok {
		jobsEnabled = v != "1"
	}
	ingestRate := 120
	if v := os.Getenv("INGEST_RATE_PER_MIN"); v != "" {
		if n, err := strconv.Atoi(v); err == nil {
			ingestRate = n
		}
	}
	return &Config{
		DatabaseURL:      databaseURL,
		AppSecret:        appSecret,
		ServerURL:        serverURL,
		Port:             port,
		CookieSecure:     cookieSecure,
		JobsEnabled:      jobsEnabled,
		IngestRatePerMin: ingestRate,
		CorsOrigin:       os.Getenv("CORS_ORIGIN"),
	}, nil
}
