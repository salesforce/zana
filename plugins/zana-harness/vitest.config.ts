import { defineConfig } from "vitest/config";

export default defineConfig({
  test: { name: "zana-harness", include: ["src/**/*.test.ts", "src/**/*.test.tsx"], testTimeout: 20000 }
});
