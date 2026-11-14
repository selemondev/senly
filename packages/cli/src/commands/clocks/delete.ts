import { confirmDestructive } from "../../core/confirm";
import { cli, quote } from "../../core/runner";
import { defineCommand } from "../../framework/command";
import { t } from "../../framework/schema";
import {
	clockArg,
	clockOptions,
	clockPath,
	clockRequest,
	clockRows,
	connect,
	type TestClock,
	working,
} from "./app";

interface Deleted {
	id: string;
	object: "test_clock";
	deleted: true;
}

interface CustomerPage {
	data: unknown[];
}

const customers = (count: number): string =>
	`${count} ${count === 1 ? "customer" : "customers"}`;

export default defineCommand({
	name: "delete",
	summary: "Delete a test clock and its customers",
	args: clockArg,
	options: {
		...clockOptions,
		yes: {
			type: "boolean",
			short: "y",
			summary: "Delete without asking",
		},
	},
	examples: [
		"npx @senly/cli clocks delete clock_1",
		"npx @senly/cli clocks delete clock_1 --yes",
	],
	notes: [
		"A terminal shows the test clock and its customer count, then asks. Any other mode needs --yes.",
	],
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
		const { args, options, output, prompts } = ctx;
		const app = await connect(ctx, cli("clocks", "delete", args.clock));
		const known = { test_clock_id: args.clock };
		const clock = await working(
			output,
			`Reading test clock ${args.clock}…`,
			() =>
				clockRequest<TestClock>(
					app,
					clockPath(args.clock),
					{ method: "GET" },
					known,
				),
		);
		const held = await working(output, "Counting its customers…", () =>
			clockRequest<CustomerPage>(
				app,
				`/customers?test_clock_id=${encodeURIComponent(args.clock)}&limit=100`,
				{ method: "GET" },
				known,
			),
		);
		const count = held.data.length;
		output.rows([
			["Test clock", clock.id],
			...clockRows(clock),
			["Customers", String(count)],
		]);
		await confirmDestructive(
			{ output, prompts, yes: options.yes },
			{
				action: `delete test clock ${clock.name || clock.id}`,
				question: `Delete test clock ${clock.name || clock.id} and ${customers(count)}?`,
				rerun: cli(
					"clocks",
					"delete",
					args.clock,
					...(options.url === undefined ? [] : ["--url", quote(options.url)]),
					"--yes",
				),
				effects: {
					clock: { id: clock.id, name: clock.name, status: clock.status },
					customers: count,
				},
			},
		);
		const deleted = await working(
			output,
			`Deleting test clock ${args.clock}…`,
			() =>
				clockRequest<Deleted>(
					app,
					clockPath(args.clock),
					{ method: "DELETE" },
					known,
				),
		);
		output.receipt("Deleted", deleted.id);
		output.rows([["Customers", `${customers(count)} deleted`]]);
		return {
			json: { clock: deleted, outcome: "deleted" },
			text: deleted.id,
		};
	},
});
