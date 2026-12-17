import { discoverConfig } from "../../src/core/config";
import { defineCommand } from "../../src/framework/command";
import { runCli } from "../../src/main";

const root = defineCommand({
	name: "senly",
	summary: "Config loading fixture",
	commands: {
		load: {
			summary: "Load the billing file",
			load: async () =>
				defineCommand({
					name: "load",
					summary: "Load the billing file",
					run: async ({ cwd }) => {
						const loaded = await discoverConfig({ cwd });
						return { json: { basePath: loaded.basePath } };
					},
				}),
		},
	},
});

await runCli(root, ["load", "--cwd", process.argv[2] ?? ".", "--json"]);
