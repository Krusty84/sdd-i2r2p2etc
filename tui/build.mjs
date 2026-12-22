/*
 * SPDX-FileCopyrightText: Copyright (c) 2026 Alexey Sedoykin
 * SPDX-License-Identifier: MIT
 */

for (const name of ["installer", "orchestrator", "validator"]) await Bun.build({
  entrypoints: [`./${name}/${name}.jsx`],
  outdir: "./dist",
  naming: `${name}.mjs`,
  target: "bun",
  minify: true,
  define: { "process.env.NODE_ENV": JSON.stringify("production") },
  plugins: [{
    name,
    setup(build) {
      // Keep imports from the kit relative to dist/.
      build.onResolve({ filter: /^\.\.\/\.\.\/(installer-lib|adapters\/.+|core\/.+|orchestrator\/.+)\.mjs$/ },
        ({ path }) => ({ path, external: true }));
      // Ink's optional React DevTools bridge is for development only.
      build.onLoad({ filter: /\/ink\/build\/devtools\.js$/ }, () => ({ contents: "", loader: "js" }));
    }
  }]
});
