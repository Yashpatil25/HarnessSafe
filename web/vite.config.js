import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

export default defineConfig({
  plugins: [react()],
  server: {
    fs: { allow: [".."] }, // deployments/*.json lives one level up
    proxy: { "/api": "http://localhost:8787" },
  },
});
