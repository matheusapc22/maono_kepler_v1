import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { runInNewContext } from "node:vm";

const packageJson = JSON.parse(
  await readFile(new URL("../package.json", import.meta.url), "utf8"),
);
const viteConfig = await readFile(
  new URL("../vite.config.ts", import.meta.url),
  "utf8",
);
const indexHtml = await readFile(
  new URL("../index.html", import.meta.url),
  "utf8",
);
const mainEntry = await readFile(
  new URL("../src/main.tsx", import.meta.url),
  "utf8",
);
const initialBootLoader = await readFile(
  new URL(
    "../src/components/loading/initial-boot-loader.ts",
    import.meta.url,
  ),
  "utf8",
);

test("Cloudflare build grants Vite a 6144 MB heap", () => {
  assert.match(
    packageJson.scripts.build,
    /vite\.js build/,
    "the production script must execute the Vite binary explicitly",
  );
  assert.match(
    packageJson.scripts.build,
    /--max-old-space-size=6144[^&]*vite\.js build/,
    "the Vite process must receive a 6144 MB heap",
  );
});

test("Vite keeps runtime-safe automatic chunk ordering", () => {
  const viteConfigCode = viteConfig
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .replace(/\/\/.*$/gm, "");

  assert.doesNotMatch(
    viteConfigCode,
    /\bmanualChunks\b/,
    "manual package chunks can introduce circular runtime initialization",
  );
  assert.match(viteConfig, /reportCompressedSize:\s*false/);
  assert.match(viteConfig, /sourcemap:\s*false/);
  assert.match(viteConfig, /minify:\s*"esbuild"/);
});

test("application displays a visible boot state instead of a blank page", () => {
  assert.match(indexHtml, /id="app-boot-fallback"/);
  assert.match(indexHtml, /__MAONO_BOOT_TIMEOUT__/);
  assert.match(indexHtml, /__MAONO_SHOW_BOOT_FAILURE__/);
  assert.match(indexHtml, /Tentar novamente/);
  assert.match(mainEntry, /acknowledgeInitialBootRuntime\(\)/);
  assert.match(
    initialBootLoader,
    /clearTimeout\(currentWindow\.__MAONO_BOOT_TIMEOUT__\)/,
  );
  assert.match(mainEntry, /Elemento raiz da aplicação não foi encontrado/);
});

test("only the login entry suppresses the loader before the fallback is parsed", () => {
  const beforeRoot = indexHtml.slice(0, indexHtml.indexOf('<div id="root">'));
  const script = beforeRoot.match(/<body>\s*<script>([\s\S]*?)<\/script>/)?.[1];
  assert.ok(script, "the entry decision must run before the first visible element");
  for (const pathname of ["/", "/login", "/login/", "/LOGIN", "/projects", "/admin", "/login/reset"]) {
    const markers = new Set();
    runInNewContext(script, {
      window: { location: { pathname } },
      document: { body: { setAttribute: name => markers.add(name) } },
    });
    const login = ["/", "/login", "/login/", "/LOGIN"].includes(pathname);
    assert.equal(markers.has("data-login-entry"), login, pathname);
  }
});

test("boot screen releases vertical page scrolling after React mounts", () => {
  assert.doesNotMatch(
    indexHtml,
    /body\s*\{[^}]*\boverflow:\s*hidden\s*;/s,
    "the permanent body rule must not lock scrolling across application routes",
  );
  assert.match(indexHtml, /body\s*\{[^}]*overflow-x:\s*hidden\s*;/s);
  assert.doesNotMatch(indexHtml, /body:has\(#app-boot-fallback\)\s*\{[^}]*overflow:\s*hidden/);
  assert.match(
    indexHtml,
    /body\[data-login-entry\]\s+#app-boot-fallback:not\(\.mm-boot-failed\)\s*\{[^}]*display:\s*none\s*;/,
    "login removes the initial overlay from hit testing without hiding the failure action",
  );
  assert.match(
    indexHtml,
    /body:not\(\[data-login-entry\]\):has\(#app-boot-fallback\)\s*\{[^}]*overflow:\s*hidden\s*;/s,
    "only a mounted boot fallback outside login may lock scrolling",
  );
});
