import { defineConfig } from "vite";

// Tauri ждёт фиксированный порт и не любит HMR-оверлеи поверх окна.
export default defineConfig({
  clearScreen: false,
  define: {
    __APP_VERSION__: JSON.stringify(process.env.npm_package_version ?? "0.0.0"),
  },
  server: {
    port: 5183,
    strictPort: true,
    watch: {
      // Cargo постоянно перезаписывает target/: Vite пытался следить за
      // сгенерированной pw_warden_lib.dll и падал с EBUSY. Rust-часть
      // отслеживает Tauri CLI, фронтенду target не нужен.
      ignored: [
        "**/src-tauri/**",
        "**/recorder/**",
        "**/Данные/**",
        "**/Запись/**",
        "**/Отправка/**",
      ],
    },
  },
  build: {
    outDir: "dist",
    emptyOutDir: true,
  },
});
