import type { Metadata, Viewport } from "next";
import { Inter, JetBrains_Mono } from "next/font/google";
import "./globals.css";
import { ThemeProvider } from "next-themes";

// Hanya dua font: Inter untuk teks biasa, JetBrains Mono untuk angka.
const inter = Inter({ subsets: ["latin"], variable: "--font-inter", weight: ["400", "500", "600", "700", "800"], display: "swap" });
const jbMono = JetBrains_Mono({ subsets: ["latin"], variable: "--font-jbmono", weight: ["400", "500", "600", "700", "800"], display: "swap" });

export const metadata: Metadata = {
  title: "PolarBear — Solar Command Center",
  description:
    "Command center monitoring & kontrol inverter surya off-grid. Aliran energi live, analitik presisi, dan kendali perangkat dari satu layar.",
  keywords: ["PolarBear", "solar", "inverter", "ESP32", "Modbus", "monitoring", "off-grid"],
  authors: [{ name: "PolarBear" }],
  icons: {
    icon: "data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 48 48'%3E%3Ccircle cx='11.5' cy='12' r='6' fill='%23171717'/%3E%3Ccircle cx='36.5' cy='12' r='6' fill='%23171717'/%3E%3Ccircle cx='24' cy='26' r='16.5' fill='%23171717'/%3E%3Cellipse cx='24' cy='31' rx='7.5' ry='6' fill='white'/%3E%3Ccircle cx='17.5' cy='21' r='2.1' fill='white'/%3E%3Ccircle cx='30.5' cy='21' r='2.1' fill='white'/%3E%3C/svg%3E",
  },
};

export const viewport: Viewport = {
  themeColor: [
    { media: "(prefers-color-scheme: dark)", color: "#111111" },
    { media: "(prefers-color-scheme: light)", color: "#f5f5f5" },
  ],
};

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html lang="id" suppressHydrationWarning>
      <body
        className={`antialiased bg-background text-foreground transition-colors duration-300 pb-shell pb-grid ${inter.variable} ${jbMono.variable}`}
      >
        <ThemeProvider attribute="class" defaultTheme="dark" enableSystem={false} disableTransitionOnChange>
          {children}
        </ThemeProvider>
      </body>
    </html>
  );
}
