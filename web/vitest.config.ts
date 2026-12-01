import path from "path";
import { defineConfig } from "vitest/config";

export default defineConfig({
  // AA-1199: next/font/google runs only inside the Next.js compiler; tests get a stub (the kit core fonts.ts, imported
  // by app/layout.tsx).
  resolve: {
    alias: {
      "@": path.resolve(__dirname),
      "next/font/google": path.resolve(__dirname, "tests/stubs/nextFontGoogle.ts"),
    },
  },
  // Node by default; a component test opts into jsdom with a `// @vitest-environment jsdom` first line.
  test: { include: ["tests/**/*.test.ts"], environment: "node", maxWorkers: 2 },
});
