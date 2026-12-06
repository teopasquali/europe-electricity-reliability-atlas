import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

export default defineConfig(({ command }) => ({
  base: command === "build" ? "/europe-electricity-reliability-atlas/" : "/",
  plugins: [react()],
  worker: { format: "es" },
}));
