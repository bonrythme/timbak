import { defineConfig } from "vitest/config";

// Tests d'intégration : demandent `docker compose up -d --wait`.
export default defineConfig({
  test: {
    include: ["packages/**/*.integration.test.ts", "apps/**/*.integration.test.ts"],
    exclude: ["**/node_modules/**"],
  },
});
