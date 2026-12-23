import type { Plugin } from "esbuild";

// In isolated esbuild fixtures, retain Kepler assertion semantics without stubbing its utils.
export const browserAssertFixture: Plugin = {
  name: "browser-assert-fixture",
  setup(plugin) {
    plugin.onResolve({ filter: /^assert$/ }, () => ({ path: "assert", namespace: "assert-fixture" }));
    plugin.onLoad({ filter: /.*/, namespace: "assert-fixture" }, () => ({
      contents: 'export default function assert(value, message) { if (!value) throw new Error(message || "Assertion failed"); }',
      loader: "js",
    }));
  },
};
