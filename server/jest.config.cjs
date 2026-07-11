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
};
