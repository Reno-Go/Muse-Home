// Client bundle for the space.
//
// Bundling is owned by the SDK so every space produces an identical
// production-mode React bundle. See @hatch/space-sdk/build for the
// canonical Bun.build() configuration (entrypoint, outdir, NODE_ENV
// define, asset naming, tailwind plugin).

import { access, mkdir, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { buildClient } from "@hatch/space-sdk/build";

// The character model (src/assets/character.glb) is not part of the
// published source: each user supplies their own GLB (see README).
// room3d.ts imports it statically, so a missing file would fail the
// build before the page could explain anything. When it is absent,
// write a minimal empty-scene GLB placeholder instead: the build
// succeeds, the room runs, and the page shows placement guidance
// (room3d reports an empty scene via onModelMissing). An existing
// model file is never touched.
const modelPath = join(
  dirname(fileURLToPath(import.meta.url)),
  "src",
  "assets",
  "character.glb",
);
try {
  await access(modelPath);
} catch {
  const json = Buffer.from(
    JSON.stringify({
      asset: { version: "2.0", generator: "homu placeholder (no model supplied)" },
      scene: 0,
      scenes: [{ nodes: [] }],
    }),
    "utf8",
  );
  const jsonPadded = Buffer.concat([
    json,
    Buffer.alloc((4 - (json.length % 4)) % 4, 0x20),
  ]);
  const header = Buffer.alloc(12);
  header.write("glTF", 0, "ascii");
  header.writeUInt32LE(2, 4);
  header.writeUInt32LE(12 + 8 + jsonPadded.length, 8);
  const chunkHeader = Buffer.alloc(8);
  chunkHeader.writeUInt32LE(jsonPadded.length, 0);
  chunkHeader.write("JSON", 4, "ascii");
  await mkdir(dirname(modelPath), { recursive: true });
  await writeFile(modelPath, Buffer.concat([header, chunkHeader, jsonPadded]));
  console.warn(
    "client/src/assets/character.glb not found: wrote an empty placeholder. " +
      "Place your own GLB model there and rebuild (see README).",
  );
}

await buildClient();
