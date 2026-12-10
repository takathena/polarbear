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
  // Dev lokal saja: /api* diteruskan ke Rust di staging (tanpa Docker lokal).
  // Production tetap lewat Caddy, rewrite ini tidak aktif.
  async rewrites() {
    if (process.env.NODE_ENV !== "development") return [];
    const origin = process.env.PB_API_ORIGIN || "http://10.10.66.10";
    return [{ source: "/api/:path*", destination: `${origin}/api/:path*` }];
  },
};

export default nextConfig;
