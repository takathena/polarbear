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
};

export default nextConfig;
