// Runs a one-shot command that loads the billing file in argv[2], as the real CLI would.
import { defineCommand } from "citty";

import { discoverConfig } from "../../src/core/config";
import { createOutput } from "../../src/core/output";
import { runCli } from "../../src/main";

const root = defineCommand({
	meta: { name: "npx @senly/cli" },
	subCommands: {
		load: defineCommand({
			args: { cwd: { type: "string", required: true } },
			run: async ({ args }) => {
				const loaded = await discoverConfig({ cwd: args.cwd });
				createOutput({ json: true }).result({ basePath: loaded.basePath });
			},
		}),
	},
});

await runCli(root, ["load", "--cwd", process.argv[2] ?? "."]);
