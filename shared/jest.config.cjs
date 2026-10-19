// shared/jest.config.cjs
//
// Kept alongside the other workspaces (client/, server/, repo root) so the
// memory settings that keep this machine from thrashing are consistent.
/** @type {import('ts-jest').JestConfigWithTsJest} */
module.exports = {
  preset: "ts-jest",
  testEnvironment: "node",
  testMatch: ["**/__tests__/**/*.test.ts", "**/*.test.ts"],
  transform: {
    // tsconfig.test.json sets isolatedModules (see that file): ts-jest then
    // transpiles file-by-file instead of building a full TypeScript program in
    // every worker, which is what gets workers OOM-killed on small machines.
    // Type correctness is still enforced by `npm run type-check`.
    "^.+\\.ts$": ["ts-jest", { tsconfig: "./tsconfig.test.json" }],
  },
  testPathIgnorePatterns: ["/node_modules/", "/dist/"],
  // A quarter of the cores (4 cores -> 1 worker). See the repo-root config.
  maxWorkers: "25%",
  workerIdleMemoryLimit: "512MB",
  coverageProvider: "v8",
  collectCoverageFrom: [
    "AI/**/*.ts",
    "constants/**/*.ts",
    "types/**/*.ts",
    "validation/**/*.ts",
    "scoring/**/*.ts",
    "voice-clip.ts",
    "!**/*.d.ts",
    "!**/node_modules/**",
    "!**/__tests__/**",
    "!**/*.test.ts",
  ],
  coverageThreshold: {
    global: {
      statements: 70,
      branches: 75,
      functions: 80,
      lines: 70,
    },
  },
};
