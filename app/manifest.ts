import type { MetadataRoute } from "next";

/** Local add-on: lets "Add to Home screen" open Boss as its own app, straight into the library. */
export default function manifest(): MetadataRoute.Manifest {
  return {
    name: "Boss",
    short_name: "Boss",
    start_url: "/library",
    display: "standalone",
    background_color: "#0b0f1c",
    theme_color: "#0b0f1c",
    icons: [
      { src: "/icon.svg", sizes: "any", type: "image/svg+xml" },
      { src: "/apple-icon.png", sizes: "180x180", type: "image/png" },
    ],
  };
}
