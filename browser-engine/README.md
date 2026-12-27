# Chelgy browser engine

Readable source for `public/render-engine/render-worker-2.js`. The original source was lost;
this was rebuilt from the bundle `render-worker.js` (md5 ae1651c2650f4ceeeab678a1274ad357).

    npm install
    npm run build        # writes dist/render-worker.js
    node tests/audio.mjs # windowed mixer against the original: must say EXACT throughout

- `src/` is the current engine. Start at `render.js`; its header explains the segments.
- `reference/` is the original engine, unchanged in behaviour, kept to compare against.
- Versions are pinned on purpose: mediabunny 1.61.3 and jassub 2.5.18. The bundle needs the
  matching `jassub-worker.wasm` beside it.
