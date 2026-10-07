// Writes a --json document far larger than a pipe buffer, on the success or the failure path.
import { defineCommand } from "citty";

import { CliError } from "../../src/core/errors";
import { sharedArgs } from "../../src/core/flags";
import { createOutput } from "../../src/core/output";
import { runCli } from "../../src/main";

const big = "x".repeat(300_000);

const root = defineCommand({
	meta: { name: "npx @senly/cli" },
	subCommands: {
		succeed: defineCommand({
			args: sharedArgs,
			run: () => createOutput({ json: true }).result({ big }),
		}),
		fail: defineCommand({
			args: sharedArgs,
			run: () => {
				throw new CliError({
					code: "BIG",
					message: "big",
					why: big,
					fix: "none",
				});
			},
		}),
	},
});

await runCli(root, [process.argv[2] ?? "succeed", "--json"]);
