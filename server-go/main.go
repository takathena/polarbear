// PolarBear server — Go (port dari server Rust Axum/SQLx).
// CLI:
//
//	polarbear-server            (default) jalankan server HTTP + jobs
//	polarbear-server seed --master-only   sinkronisasi profil master (aman)
//	polarbear-server seed --demo --wipe   seed demo DESTRUKTIF (butuh ALLOW_DESTRUCTIVE_SEED=1)
package main

import (
	"context"
	"crypto/sha512"
	"embed"
	"fmt"
	"io/fs"
	"log"
	"net/http"
	"os"
	"sort"
	"strconv"
	"strings"
	"time"

	"github.com/jackc/pgx/v5/pgxpool"
)

//go:embed migrations/*.sql
var migrationsFS embed.FS

func loadDotEnv(path string) {
	data, err := os.ReadFile(path)
	if err != nil {
		return
	}
	for _, line := range strings.Split(string(data), "\n") {
		line = strings.TrimSpace(line)
		if line == "" || strings.HasPrefix(line, "#") {
			continue
		}
		line = strings.TrimPrefix(line, "export ")
		k, v, ok := strings.Cut(line, "=")
		if !ok {
			continue
		}
		v = strings.Trim(strings.TrimSpace(v), "\"'")
		if _, exists := os.LookupEnv(strings.TrimSpace(k)); !exists {
			os.Setenv(strings.TrimSpace(k), v)
		}
	}
}

func loadConfigOrDie() *Config {
	if p := os.Getenv("ENV_FILE"); p != "" {
		loadDotEnv(p)
	} else if _, err := os.Stat(".env"); err == nil {
		loadDotEnv(".env")
	}
	cfg, err := configFromEnv()
	if err != nil {
		fmt.Fprintf(os.Stderr, "\n== START DITOLAK ==\n%s\n", err.Error())
		os.Exit(1)
	}
	return cfg
}

func makePool(ctx context.Context, cfg *Config) *pgxpool.Pool {
	pcfg, err := pgxpool.ParseConfig(cfg.DatabaseURL)
	if err != nil {
		log.Fatalf("DATABASE_URL tidak valid: %v", err)
	}
	pcfg.MaxConns = 10
	pool, err := pgxpool.NewWithConfig(ctx, pcfg)
	if err != nil {
		log.Fatalf("Gagal terhubung ke PostgreSQL — cek DATABASE_URL: %v", err)
	}
	return pool
}

func ensureTimescale(ctx context.Context, pool *pgxpool.Pool) {
	if _, err := pool.Exec(ctx, "CREATE EXTENSION IF NOT EXISTS timescaledb"); err != nil {
		log.Printf("WARN CREATE EXTENSION timescaledb gagal (abaikan jika sudah aktif): %v", err)
	}
	var ext *string
	_ = pool.QueryRow(ctx, "SELECT extname FROM pg_extension WHERE extname = 'timescaledb'").Scan(&ext)
	if ext == nil {
		log.Printf("ERROR TimescaleDB TIDAK aktif di database ini — hypertable & continuous aggregate tidak tersedia!")
	}
}

// runMigrations menerapkan migrasi SQL yang belum jalan, kompatibel tabel
// _sqlx_migrations milik sqlx (version, description, success, checksum SHA-384).
func runMigrations(ctx context.Context, pool *pgxpool.Pool) {
	_, err := pool.Exec(ctx, `CREATE TABLE IF NOT EXISTS _sqlx_migrations (
		version BIGINT PRIMARY KEY,
		description TEXT NOT NULL,
		installed_on TIMESTAMPTZ NOT NULL DEFAULT now(),
		success BOOLEAN NOT NULL,
		checksum BYTEA NOT NULL,
		execution_time BIGINT NOT NULL DEFAULT 0
	)`)
	if err != nil {
		log.Fatalf("MIGRASI GAGAL (siapkan tabel _sqlx_migrations): %v", err)
	}
	applied := map[int64]bool{}
	rows, err := pool.Query(ctx, "SELECT version FROM _sqlx_migrations WHERE success = true")
	if err == nil {
		defer rows.Close()
		for rows.Next() {
			var v int64
			if rows.Scan(&v) == nil {
				applied[v] = true
			}
		}
	}
	entries, err := fs.ReadDir(migrationsFS, "migrations")
	if err != nil {
		log.Fatalf("MIGRASI GAGAL (baca embed): %v", err)
	}
	names := []string{}
	for _, e := range entries {
		names = append(names, e.Name())
	}
	sort.Strings(names)
	for _, name := range names {
		verStr, rest, _ := strings.Cut(name, "_")
		version, err := strconv.ParseInt(verStr, 10, 64)
		if err != nil {
			continue
		}
		if applied[version] {
			continue
		}
		data, err := migrationsFS.ReadFile("migrations/" + name)
		if err != nil {
			log.Fatalf("MIGRASI GAGAL (%s): %v", name, err)
		}
		start := time.Now()
		tx, err := pool.Begin(ctx)
		if err != nil {
			log.Fatalf("MIGRASI GAGAL (%s): %v", name, err)
		}
		if _, err := tx.Exec(ctx, string(data)); err != nil {
			tx.Rollback(ctx)
			log.Fatalf("MIGRASI GAGAL (%s): %v", name, err)
		}
		sum := sha512.Sum384(data)
		desc := strings.TrimSuffix(rest, ".sql")
		if _, err := tx.Exec(ctx,
			"INSERT INTO _sqlx_migrations (version, description, success, checksum, execution_time) VALUES ($1,$2,true,$3,$4)",
			version, desc, sum[:], time.Since(start).Microseconds()); err != nil {
			tx.Rollback(ctx)
			log.Fatalf("MIGRASI GAGAL (%s catat): %v", name, err)
		}
		if err := tx.Commit(ctx); err != nil {
			log.Fatalf("MIGRASI GAGAL (%s commit): %v", name, err)
		}
		log.Printf("migrasi %s OK", name)
	}
	log.Printf("migrasi skema OK")
}

type seedFlags struct {
	demo bool
	wipe bool
}

func parseArgs(args []string) (cmd string, sf seedFlags) {
	cmd = "serve"
	rest := args
	if len(rest) > 0 && !strings.HasPrefix(rest[0], "-") {
		cmd = rest[0]
		rest = rest[1:]
	}
	for _, a := range rest {
		switch a {
		case "--demo":
			sf.demo = true
		case "--wipe":
			sf.wipe = true
		}
	}
	return cmd, sf
}

func main() {
	log.SetFlags(log.LstdFlags)
	ctx := context.Background()
	cmd, sf := parseArgs(os.Args[1:])
	cfg := loadConfigOrDie()
	pool := makePool(ctx, cfg)
	defer pool.Close()
	// Tunggu DB siap (init pertama TimescaleDB bisa >30 detik) — hindari crash-loop "connection refused".
	for i := 0; i < 60; i++ {
		if err := pool.Ping(ctx); err == nil {
			break
		}
		if i == 59 {
			log.Fatalf("DATABASE_URL tidak terjangkau setelah 120 detik — cek koneksi PostgreSQL")
		}
		time.Sleep(2 * time.Second)
	}
	ensureTimescale(ctx, pool)

	switch cmd {
	case "seed":
		runMigrations(ctx, pool)
		if sf.demo {
			if err := seedDemo(ctx, pool, sf.wipe); err != nil {
				fmt.Fprintf(os.Stderr, "SEED DITOLAK/GAGAL: %v\n", err)
				os.Exit(1)
			}
			fmt.Println("SEED DEMO OK")
		} else {
			if err := seedMaster(ctx, pool, cfg.ServerURL); err != nil {
				log.Fatalf("seed master gagal: %v", err)
			}
			fmt.Println("SEED MASTER OK (profil + app settings) — tidak ada data dihapus")
		}
		return
	case "serve", "":
		runMigrations(ctx, pool)
		if err := seedMaster(ctx, pool, cfg.ServerURL); err != nil {
			log.Fatalf("seed master gagal: %v", err)
		}
		state := newAppState(cfg, pool)
		if cfg.JobsEnabled {
			go runJobs(state)
		}
		srv := &http.Server{
			Addr:    fmt.Sprintf(":%d", cfg.Port),
			Handler: buildRouter(state),
		}
		log.Printf("PolarBear server (Go) listening on http://0.0.0.0:%d — UI Next.js dilayani terpisah", cfg.Port)
		if err := srv.ListenAndServe(); err != nil {
			log.Fatalf("server error: %v", err)
		}
	default:
		fmt.Fprintf(os.Stderr, "perintah tidak dikenal: %s (pakai: serve | seed [--demo --wipe])\n", cmd)
		os.Exit(1)
	}
}
