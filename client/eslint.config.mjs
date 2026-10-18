import tseslint from "typescript-eslint";

/**
 * Client ESLint configuration (flat config).
 *
 * `@typescript-eslint/no-explicit-any` is enforced for all source files. The
 * former per-file backlog (socket/network payloads, scenes, handlers) has been
 * typed down via the shared socket-event contract, so only test scaffolding
 * stays exempt.
 */
export default tseslint.config(
  {
    ignores: ["dist/**", "coverage/**", ".wrangler/**", "node_modules/**"],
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
    files: ["**/*.test.ts"],
    rules: {
      "@typescript-eslint/no-explicit-any": "off",
    },
  },
);
