const js = require("@eslint/js");
const globals = require("globals");
const tseslint = require("typescript-eslint");

module.exports = tseslint.config(
  { ignores: ["dist", "node_modules", "test-results", "playwright-report"] },
  js.configs.recommended,
  ...tseslint.configs.recommended,
  { files: ["**/*.{ts,tsx}"], languageOptions: { globals: { ...globals.node, ...globals.browser } } },
  { files: ["**/*.js"], rules: { "@typescript-eslint/no-require-imports": "off" }, languageOptions: { globals: globals.node, sourceType: "commonjs" } },
);
