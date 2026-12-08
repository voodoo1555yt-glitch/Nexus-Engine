import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

// In development, proxy API calls to NEXUS Core so the browser talks to one origin.
const target = process.env.NEXUS_API_URL ?? "http://127.0.0.1:8080";

export default defineConfig({
  plugins: [react()],
  server: {
    port: 5173,
    proxy: { "/api": target, "/health": target },
  },
});
