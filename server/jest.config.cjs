// server/jest.config.cjs
// Jest treats server/package.json as the project root and won't walk up to the
// repo-root jest.config.cjs, so ts-jest must be wired here explicitly.
/** @type {import('ts-jest').JestConfigWithTsJest} */
module.exports = {
  preset: "ts-jest",
  testEnvironment: "node",
  testMatch: ["**/*.test.ts", "**/__tests__/**/*.[jt]s?(x)"],
  transform: {
    // tsconfig.test.json sets isolatedModules (see that file): ts-jest then
    // transpiles file-by-file instead of building a full TypeScript program in
    // every worker. That program is what pushes workers into hundreds of MB and
    // gets them OOM-killed on memory-constrained machines. Type correctness is
    // still enforced by `npm run type-check`.
    "^.+\\.ts$": ["ts-jest", { tsconfig: "./tsconfig.test.json" }],
  },
  moduleNameMapper: {
    "^uuid$": "<rootDir>/__mocks__/uuid.js",
    "^@shared/(.*)$": "<rootDir>/../shared/$1",
  },
  testPathIgnorePatterns: ["/node_modules/", "/dist/"],
  // ts-jest holds a TypeScript program per worker, so each extra worker costs
  // hundreds of MB. Jest's default (cores - 1) exhausts RAM on small or
  // memory-pressured machines and gets workers SIGKILLed. A quarter of the
  // cores keeps CI parallelism while staying small locally (4 cores -> 1).
  maxWorkers: "25%",
  // Recycle a worker that grows past this instead of letting it accumulate.
  workerIdleMemoryLimit: "512MB",
  // The default babel-istanbul provider pulls in test-exclude@6, which is
  // incompatible with the forced glob@11 (promisify(glob) throws on Node 26).
  // The V8 provider measures coverage without that code path.
  coverageProvider: "v8",
  collectCoverageFrom: [
    "src/**/*.ts",
    "!src/**/*.test.ts",
    "!src/**/__tests__/**",
    "!src/**/*.d.ts",
    "!src/test-support/**",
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
