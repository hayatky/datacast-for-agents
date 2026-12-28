import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";

it("mounts the HOME config after -- and passes subsequent options through literally", ({ onTestFinished }) => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "datacast-wrapper-")));
  onTestFinished(() => rmSync(root, { recursive: true, force: true }));
  const directory = join(root, ".config", "datacast-for-agents");
  mkdirSync(directory, { recursive: true });
  const config = join(directory, "config.toml");
  writeFileSync(config, "");
  writeFileSync(join(root, "docker"), '#!/bin/sh\nprintf "%s\\n" "$@"\n', { mode: 0o755 });
  for (const args of [["--", "services"], ["--", "fetch", "--no-config", "--ts", "missing", "--config", "missing"]]) {
    const output = execFileSync("bash", ["skills/datacast-for-agents/scripts/datacast.sh", ...args], {
      encoding: "utf8", env: { PATH: `${root}:${process.env.PATH}`, HOME: root, XDG_CONFIG_HOME: "relative" },
    }).trimEnd().split("\n");
    expect(output).toContain(`${config}:/config/config.toml:ro`);
    expect(output.slice(-args.length)).toEqual(args);
  }
});
