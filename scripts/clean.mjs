import fs from "node:fs";
for (const d of ["dist", "release", "test/.artifacts"]) fs.rmSync(d, {recursive: true, force: true});
