// ESM-capable Jest config for the client workspace.
//
// The client is authored as ESM and uses Vite-only globals (import.meta.env),
// so ts-jest must transpile with an ESM module target. Run with:
//   NODE_OPTIONS=--experimental-vm-modules npx jest -c client/jest.config.cjs
const { createDefaultEsmPreset } = require("ts-jest");

/** @type {import('ts-jest').JestConfigWithTsJest} */
module.exports = {
  ...createDefaultEsmPreset({
    tsconfig: {
      target: "ES2022",
      module: "ESNext",
      moduleResolution: "bundler",
      allowImportingTsExtensions: true,
      esModuleInterop: true,
      isolatedModules: true,
      skipLibCheck: true,
      types: ["jest", "node"],
    },
  }),
  testEnvironment: "node",
  testMatch: ["**/__tests__/**/*.test.ts"],
  moduleNameMapper: {
    "^@shared/(.*)$": "<rootDir>/../shared/$1",
  },
  // The default babel-istanbul provider pulls in test-exclude@6 (incompatible
  // with the forced glob@11), so use the V8 provider for coverage.
  coverageProvider: "v8",
  collectCoverageFrom: [
    "lib/**/*.ts",
    "managers/**/*.ts",
    "scenes/**/*.ts",
    "!**/*.test.ts",
    "!**/__tests__/**",
    "!**/*.d.ts",
  ],
  // Most of the client is Phaser scenes; the floor guards the logic-heavy
  // modules (network layer, handlers, pure helpers). Current measured coverage
  // is ~17.7% statements / ~68% branches / ~44% functions; the floor sits a
  // couple of points below so incidental drift doesn't break CI while still
  // catching real regressions.
  coverageThreshold: {
    global: {
      statements: 15,
      branches: 65,
      functions: 41,
      lines: 15,
    },
  },
  testPathIgnorePatterns: ["/node_modules/", "/dist/"],
};
