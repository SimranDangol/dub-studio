import type { Metadata } from "next";
import "./globals.css";

export const metadata: Metadata = {
  title: "Dub Studio — Video dubbing workspace",
  description: "Translate, voice, and fine-tune video dubs in a creator-friendly studio.",
};

export default function RootLayout({ children }: LayoutProps<"/">) {
  return <html lang="en"><body>{children}</body></html>;
}
