import { defineConfig } from "vitest/config";

// Tests unitaires : rapides, sans Docker ni réseau.
export default defineConfig({
  test: {
    projects: ["packages/*", "apps/api"],
    exclude: ["**/node_modules/**", "**/dist/**", "**/e2e/**", "**/*.integration.test.ts"],
  },
});
