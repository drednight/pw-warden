import { defineConfig } from "vite";

// Tauri ждёт фиксированный порт и не любит HMR-оверлеи поверх окна.
export default defineConfig({
  clearScreen: false,
  server: {
    port: 5183,
    strictPort: true,
  },
  build: {
    outDir: "dist",
    emptyOutDir: true,
  },
});
