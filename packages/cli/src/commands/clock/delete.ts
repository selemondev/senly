import { cli } from "../../core/runner";
import { defineCommand } from "../../framework/command";
import { t } from "../../framework/schema";
import {
	clockArg,
	clockOptions,
	clockPath,
	clockRequest,
	connect,
	working,
} from "./app";

interface Deleted {
	id: string;
	object: "test_clock";
	deleted: true;
}

export default defineCommand({
	name: "delete",
	summary: "Delete a test clock and its customers",
	args: clockArg,
	options: clockOptions,
	examples: ["npx @senly/cli clock delete clock_1"],
	context: ["billing-file", "app"],
	result: t.object({
		clock: t.object({
			id: t.string("Test clock ID"),
			object: t.enum(["test_clock"]),
			deleted: t.boolean(),
		}),
		outcome: t.enum(["deleted"]),
	}),
	run: async (ctx) => {
		const { args, output } = ctx;
		const app = await connect(ctx, cli("clock", "delete", args.clock));
		const deleted = await working(
			output,
			`Deleting test clock ${args.clock}…`,
			() =>
				clockRequest<Deleted>(
					app,
					clockPath(args.clock),
					{ method: "DELETE" },
					{ test_clock_id: args.clock },
				),
		);
		output.receipt("Deleted", deleted.id);
		output.rows([["Customers", "deleted with the test clock"]]);
		return {
			json: { clock: deleted, outcome: "deleted" },
			text: deleted.id,
		};
	},
});
