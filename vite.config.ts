import { defineConfig } from "vite";

export default defineConfig({
  /** GitHub Pages: BASE_PATH=/r-base/ npm run build */
  base: process.env.BASE_PATH ?? "./",
  build: {
    outDir: "dist",
    assetsDir: "assets",
    sourcemap: true,
    rollupOptions: {
      input: {
        main: "index.html",
        embed: "embed.html",
      },
    },
  },
  server: {
    port: 5173,
    strictPort: true,
  },
});