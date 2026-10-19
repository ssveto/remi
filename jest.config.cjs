/** @type {import('ts-jest').JestConfigWithTsJest} */
module.exports = {
  preset: "ts-jest",
  testEnvironment: "node",
  testMatch: ["**/*.test.ts", "**/__tests__/**/*.[jt]s?(x)"],
  transform: {
    "^.+\\.ts$": [
      "ts-jest",
      {
        tsconfig: "tsconfig.test.json",
      },
    ],
  },
  moduleNameMapper: {
    "^uuid$": "<rootDir>/__mocks__/uuid.js",
    "^@shared/(.*)$": "<rootDir>/shared/$1",
  },
  transformIgnorePatterns: ["node_modules/(?!(uuid)/)"],
  testPathIgnorePatterns: ["/node_modules/", "/dist/"],
  // ts-jest holds a TypeScript program per worker, so each extra worker costs
  // hundreds of MB. Jest's default (cores - 1) exhausts RAM on small or
  // memory-pressured machines and gets workers SIGKILLed. A quarter of the
  // cores keeps CI parallelism while staying small locally (4 cores -> 1).
  maxWorkers: "25%",
  // Recycle a worker that grows past this instead of letting it accumulate.
  workerIdleMemoryLimit: "512MB",
};
