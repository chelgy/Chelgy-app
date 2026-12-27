import { build } from "esbuild";
const out = process.argv[2] || "dist/render-worker.js";
await build({ entryPoints: ["src/worker.js"], outfile: out, bundle: true, format: "esm", minify: true, target: "es2022",
  external: ["module", "worker_threads", "node:*"], legalComments: "eof",
  banner: { js: "globalThis.process=globalThis.process||{env:{}};" }, logLevel: "info" });
