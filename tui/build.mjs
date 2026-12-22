/*
 * SPDX-FileCopyrightText: Copyright (c) 2026 Alexey Sedoykin
 * SPDX-License-Identifier: MIT
 */

await Bun.build({
  entrypoints: ["./installer/installer.jsx"],
  outdir: "./dist",
  naming: "installer.mjs",
  target: "bun",
  minify: true,
  define: { "process.env.NODE_ENV": JSON.stringify("production") },
  plugins: [{
    name: "installer",
    setup(build) {
      // installer/ and dist/ are siblings. Keep the original kit imports.
      build.onResolve({ filter: /^\.\.\/\.\.\/(installer-lib|adapters\/registry)\.mjs$/ },
        ({ path }) => ({ path, external: true }));
      // Ink's optional React DevTools bridge is for development only.
      build.onLoad({ filter: /\/ink\/build\/devtools\.js$/ }, () => ({ contents: "", loader: "js" }));
    }
  }]
});
