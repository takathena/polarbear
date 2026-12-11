import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  output: "standalone",
  // Izinkan HMR dev mode diakses dari IP LAN staging (hanya efek saat `next dev`).
  allowedDevOrigins: ["10.10.66.10"],
  /* config options here */
  typescript: {
    ignoreBuildErrors: true,
  },
  reactStrictMode: false,
  // /api* diteruskan ke Rust: dev lokal lewat Caddy staging, production langsung
  // ke 127.0.0.1:8080 agar port UI standalone (3000) juga bisa login tanpa Caddy.
  // Jalur normal lewat Caddy :80 tetap langsung ke Rust dan tidak terpengaruh.
  async rewrites() {
    const origin = process.env.PB_API_ORIGIN || (process.env.NODE_ENV === "development" ? "http://10.10.66.10" : "http://127.0.0.1:8080");
    return [{ source: "/api/:path*", destination: `${origin}/api/:path*` }];
  },
};

export default nextConfig;
