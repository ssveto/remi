// server/jest.config.cjs
// Jest treats server/package.json as the project root and won't walk up to the
// repo-root jest.config.cjs, so ts-jest must be wired here explicitly.
/** @type {import('ts-jest').JestConfigWithTsJest} */
module.exports = {
  preset: "ts-jest",
  testEnvironment: "node",
  testMatch: ["**/*.test.ts", "**/__tests__/**/*.[jt]s?(x)"],
  transform: {
    "^.+\\.ts$": ["ts-jest", { tsconfig: "./tsconfig.test.json" }],
  },
  moduleNameMapper: {
    "^uuid$": "<rootDir>/__mocks__/uuid.js",
    "^@shared/(.*)$": "<rootDir>/../shared/$1",
  },
  testPathIgnorePatterns: ["/node_modules/", "/dist/"],
  // The default babel-istanbul provider pulls in test-exclude@6, which is
  // incompatible with the forced glob@11 (promisify(glob) throws on Node 26).
  // The V8 provider measures coverage without that code path.
  coverageProvider: "v8",
  collectCoverageFrom: [
    "src/**/*.ts",
    "!src/**/*.test.ts",
    "!src/**/__tests__/**",
    "!src/**/*.d.ts",
  ],
  // Floors match the current baseline; raise them as coverage improves.
  coverageThreshold: {
    global: {
      statements: 55,
      branches: 60,
      functions: 40,
      lines: 55,
    },
  },
};
