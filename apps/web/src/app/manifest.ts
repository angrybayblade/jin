import type { MetadataRoute } from "next";

/**
 * The web app manifest: with it (over HTTPS, e.g. jin on a VM behind exe.dev's proxy), Chrome on
 * Android offers "Install app", and jin opens from the home screen in its own window, without the
 * browser's bars. The icons are jin's app icon (apps/desktop/icon.svg) at the sizes it needs.
 */
export default function manifest(): MetadataRoute.Manifest {
  return {
    name: "jin",
    short_name: "jin",
    description: "Catch up, decide what matters, and run agents on it.",
    start_url: "/",
    scope: "/",
    display: "standalone",
    background_color: "#141316",
    theme_color: "#141316",
    icons: [
      { src: "/icon-192.png", sizes: "192x192", type: "image/png", purpose: "any" },
      { src: "/icon-512.png", sizes: "512x512", type: "image/png", purpose: "any" },
    ],
  };
}
