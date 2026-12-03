import type { Metadata } from "next";
import "./globals.css";

export const metadata: Metadata = {
  title: "Dub Studio — Audio & Video Localization Workstation",
  description:
    "Browser-native video dubbing, duration-constrained translation, creative agent timeline editing, and MCP tooling.",
};

export default function RootLayout({ children }: LayoutProps<"/">) {
  return (
    <html lang="en" className="dark">
      <body className="min-h-screen bg-zinc-950 text-zinc-100 antialiased selection:bg-amber-400/25 selection:text-amber-100">
        {children}
      </body>
    </html>
  );
}
