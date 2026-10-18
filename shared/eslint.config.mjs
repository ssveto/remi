import tseslint from "typescript-eslint";

/**
 * Shared ESLint configuration (flat config).
 *
 * `@typescript-eslint/no-explicit-any` is enforced as an error for source
 * files now that the shared `any` backlog is cleared. Test files may still use
 * `any` for doubles and event capture, so the rule stays off there.
 */
export default tseslint.config(
  {
    ignores: ["dist/**", "coverage/**", "node_modules/**"],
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
    // Test scaffolding legitimately uses `any` (private-member access, loose
    // event capture). Keep the rule relaxed for specs only.
    files: ["**/*.test.ts", "**/__tests__/**"],
    rules: {
      "@typescript-eslint/no-explicit-any": "off",
    },
  },
);
