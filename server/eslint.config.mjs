import tseslint from "typescript-eslint";

/**
 * Server ESLint configuration (flat config).
 *
 * `@typescript-eslint/no-explicit-any` is enforced for source files; the
 * server `any` backlog (socket wrappers, room id, AI plan result, deck peek)
 * has been typed down and outbound payloads are checked against the shared
 * socket-event contract. Test scaffolding stays exempt.
 */
export default tseslint.config(
  {
    ignores: [
      "dist/**",
      "coverage/**",
      "node_modules/**",
      "logs/**",
      "uploads/**",
    ],
  },
  ...tseslint.configs.recommended,
  {
    rules: {
      "@typescript-eslint/no-explicit-any": "error",
      "@typescript-eslint/no-unused-vars": [
        "warn",
        {
          argsIgnorePattern: "^_",
          varsIgnorePattern: "^_",
          caughtErrorsIgnorePattern: "^_",
        },
      ],
      "@typescript-eslint/ban-ts-comment": "off",
      "@typescript-eslint/no-require-imports": "off",
      "@typescript-eslint/no-namespace": "off",
      "@typescript-eslint/no-unsafe-function-type": "warn",
      "@typescript-eslint/no-this-alias": "warn",
      "@typescript-eslint/no-empty-object-type": "warn",
      "prefer-rest-params": "warn",
    },
  },
  {
    /** Test doubles and loose event capture may keep using `any`. */
    files: ["**/*.test.ts", "**/__tests__/**"],
    rules: {
      "@typescript-eslint/no-explicit-any": "off",
    },
  },
);
