import type { Metadata } from "next";
import type { ReactNode } from "react";
import { Inter, JetBrains_Mono } from "next/font/google";
import "./globals.css";

const inter = Inter({
  subsets: ["latin"],
  variable: "--font-inter",
  display: "swap",
});

const jetbrainsMono = JetBrains_Mono({
  subsets: ["latin"],
  variable: "--font-jetbrains-mono",
  display: "swap",
});

export const metadata: Metadata = {
  title: "Dub Studio — Audio & Video Localization Workstation",
  description:
    "Browser-native video dubbing, duration-constrained translation, creative agent timeline editing, and MCP tooling.",
};

export default function RootLayout({
  children,
}: Readonly<{ children: ReactNode }>) {
  return (
    <html lang="en" className={`dark ${inter.variable} ${jetbrainsMono.variable}`}>
      <body className={`${inter.className} min-h-screen bg-zinc-950 text-sm text-zinc-100 antialiased selection:bg-amber-400/25 selection:text-amber-100`}>
        {children}
      </body>
    </html>
  );
}
