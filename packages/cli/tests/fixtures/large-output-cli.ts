import { CliError } from "../../src/core/errors";
import { defineCommand } from "../../src/framework/command";
import { runCli } from "../../src/main";

const big = "x".repeat(300_000);

const root = defineCommand({
	name: "senly",
	summary: "Large output fixture",
	commands: {
		succeed: {
			summary: "Print a large document",
			load: async () =>
				defineCommand({
					name: "succeed",
					summary: "Print a large document",
					run: async () => ({ json: { big } }),
				}),
		},
		fail: {
			summary: "Fail with a large document",
			load: async () =>
				defineCommand({
					name: "fail",
					summary: "Fail with a large document",
					run: async () => {
						throw new CliError({
							reason: "internal_error",
							message: "big",
							data: { big },
						});
					},
				}),
		},
	},
});

await runCli(root, [process.argv[2] ?? "succeed", "--json"]);
