import { defineConfig } from "vitest/config";

export default defineConfig({
  // Relative asset paths so the built site works from a GitHub Pages
  // project subpath (/<repo>/) as well as from a local dev server.
  base: "./",
  test: {
    environment: "node",
    include: ["tests/**/*.test.ts"],
  },
});
