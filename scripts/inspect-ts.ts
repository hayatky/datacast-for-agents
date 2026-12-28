import { createReadStream } from "node:fs";
import { lstat, mkdir, realpath, writeFile } from "node:fs/promises";
import { basename, dirname, join, resolve } from "node:path";
import { parseArgs } from "node:util";
import { CarouselCollector } from "../src/arib/carousel.js";

async function exists(path: string) {
  try {
    await lstat(path);
    return true;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return false;
    throw error;
  }
}

async function dumpDirectory(path: string, force: boolean) {
  const target = resolve(path);
  let ancestor = target;
  while (!(await exists(ancestor))) ancestor = dirname(ancestor);
  const parent = await realpath(ancestor);
  const directory = resolve(parent, target.slice(ancestor.length).replace(/^\/+/, ""));
  if (!force) {
    for (let at = directory; ; at = dirname(at)) {
      if (basename(at) === ".git" || (await exists(join(at, ".git"))))
        throw new Error("Refusing to dump inside a Git working tree. Use --force to allow it.");
      if (at === dirname(at)) break;
    }
  }
  await mkdir(directory, { recursive: true });
  return directory;
}

async function main() {
  const { positionals, values } = parseArgs({
    allowPositionals: true,
    options: {
      "service-id": { type: "string" },
      "dump-dir": { type: "string" },
      force: { type: "boolean", default: false },
    },
  });
  if (positionals.length !== 1)
    throw new Error("Usage: inspect-ts <ts-file> [--service-id <id>] [--dump-dir <dir>] [--force]");
  const serviceId = values["service-id"] === undefined ? undefined : Number(values["service-id"]);
  if (serviceId !== undefined && (!Number.isInteger(serviceId) || serviceId < 1 || serviceId > 65535))
    throw new Error("Service ID must be an integer from 1 to 65535");
  const dir =
    values["dump-dir"] === undefined ? null : await dumpDirectory(values["dump-dir"], values.force);
  const collector = new CarouselCollector({ serviceId });
  const { modules, ...metadata } = await collector.collect(createReadStream(positionals[0]!));
  const summary = [];
  for (const [index, { files, data, ...info }] of modules.entries()) {
    const entries = [];
    for (const [i, file] of files.entries()) {
      const { data: bytes, ...description } = file;
      const label = basename(file.contentLocation || info.name || "data.bin")
        .replace(/[^A-Za-z0-9._-]/g, "_")
        .slice(0, 120);
      const filename = dir ? `${index}-${i}-${label}` : undefined;
      if (dir && filename) await writeFile(join(dir, filename), bytes, { flag: "wx", mode: 0o600 });
      entries.push({ ...description, size: bytes.length, filename });
    }
    summary.push({ ...info, size: data.length, files: entries });
  }
  console.log(JSON.stringify({ ...metadata, modules: summary }, null, 2));
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
});
