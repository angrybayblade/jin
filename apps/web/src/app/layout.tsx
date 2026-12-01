import type { Metadata, Viewport } from "next";
import { cookies } from "next/headers";
import type { ReactNode } from "react";
import { DesktopShell } from "@/components/DesktopShell";
import { AnimatedFavicon } from "@/components/AnimatedFavicon";
import { LAYOUT_BOOT } from "@/lib/layout";
import "@/design/tokens.css";
import "./globals.css";

export const metadata: Metadata = {
  title: "jin",
  description: "Catch up, decide what matters, and run agents on it.",
  // Added to a phone's home screen: its icon, and on iOS full screen without Safari's bars.
  icons: { apple: "/apple-touch-icon.png" },
  appleWebApp: { capable: true, title: "jin", statusBarStyle: "black-translucent" },
};

/** viewport-fit=cover: the page runs under the notch and home bar, and pads itself with env(safe-area-inset-*). */
export const viewport: Viewport = {
  width: "device-width",
  initialScale: 1,
  viewportFit: "cover",
  // The phone's status bar and task switcher take jin's background.
  themeColor: [
    { media: "(prefers-color-scheme: dark)", color: "#141316" },
    { media: "(prefers-color-scheme: light)", color: "#ffffff" },
  ],
};

export default async function RootLayout({ children }: { children: ReactNode }) {
  // Theme and density are cookies, so the first paint is already right (no flash).
  const jar = await cookies();
  const choice = jar.get("jin-theme")?.value;
  const theme = choice === "light" || choice === "dark" ? choice : undefined;
  const density = jar.get("jin-density")?.value === "comfortable" ? "comfortable" : "compact";
  return (
    <html lang="en" data-theme={theme} data-density={density} suppressHydrationWarning>
      <head>
        {/* Sidebar width, pane splits and hidden panes, from this browser, before first paint. */}
        <script dangerouslySetInnerHTML={{ __html: LAYOUT_BOOT }} />
        {/* The web app manifest (with it, Chrome on Android offers "Install app"). Fetched with the
            page's cookies: behind a signing-in proxy (exe.dev's), a manifest fetched without them
            gets the proxy's 401 and the app cannot be installed. */}
        <link rel="manifest" href="/manifest.webmanifest" crossOrigin="use-credentials" />
      </head>
      <body>
        <AnimatedFavicon />
        <DesktopShell />
        {children}
      </body>
    </html>
  );
}
