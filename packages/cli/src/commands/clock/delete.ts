import { defineCommand } from "citty";

import { withSpinner } from "../../core/dev-app";
import { createOutput } from "../../core/output";
import { cli } from "../../core/runner";
import { clockArgs, clockPath, clockRequest, connect, idArg } from "./app";

interface Deleted {
	id: string;
	object: "test_clock";
	deleted: true;
}

export default defineCommand({
	meta: {
		name: "delete",
		description: "Delete a test clock and the customers on it",
	},
	args: { ...clockArgs, id: idArg },
	run: async ({ args }) => {
		const output = createOutput({ json: args.json });
		output.intro("Delete a test clock");
		const app = await connect(args, cli("clock", "delete", args.id));
		const deleted = await withSpinner(
			output,
			`Deleting ${args.id}`,
			() =>
				clockRequest<Deleted>(
					app,
					clockPath(args.id),
					{ method: "DELETE" },
					{ test_clock_id: args.id },
				),
			(result) => `Deleted ${result.id} and its customers`,
		);
		output.outro("Done");
		output.result(deleted);
	},
});
