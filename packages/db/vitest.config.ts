import { defineProject } from "vitest/config";

export default defineProject({
  test: { name: "db", include: ["src/**/*.test.ts"], exclude: ["**/*.integration.test.ts"], passWithNoTests: true },
});
