import type { Metadata } from "next";
import { Geist, Geist_Mono } from "next/font/google";
import "./globals.css";
import { ThemeProvider } from "next-themes";

const geistSans = Geist({
  variable: "--font-geist-sans",
  subsets: ["latin"],
});

const geistMono = Geist_Mono({
  variable: "--font-geist-mono",
  subsets: ["latin"],
});

export const metadata: Metadata = {
  title: "PolarBear — Solar Inverter Monitor",
  description:
    "Off-grid solar inverter monitoring & control SaaS. ESP32 gateway via Modbus RS485: dashboard, alerts, weather-aware savings, subscriptions.",
  keywords: ["PolarBear", "solar", "inverter", "ESP32", "Modbus", "monitoring", "off-grid"],
  authors: [{ name: "PolarBear" }],
  icons: {
    icon: "data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 48 48'%3E%3Ccircle cx='11.5' cy='12' r='6' fill='%23171717'/%3E%3Ccircle cx='36.5' cy='12' r='6' fill='%23171717'/%3E%3Ccircle cx='24' cy='26' r='16.5' fill='%23171717'/%3E%3Cellipse cx='24' cy='31' rx='7.5' ry='6' fill='white'/%3E%3Ccircle cx='17.5' cy='21' r='2.1' fill='white'/%3E%3Ccircle cx='30.5' cy='21' r='2.1' fill='white'/%3E%3C/svg%3E",
  },
};

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html lang="id" suppressHydrationWarning>
      <body
        className={`${geistSans.variable} ${geistMono.variable} antialiased bg-background text-foreground transition-colors duration-300`}
      >
        <ThemeProvider attribute="class" defaultTheme="system" enableSystem disableTransitionOnChange>
          {children}
        </ThemeProvider>
      </body>
    </html>
  );
}
