import { canceled, CliError } from "./errors";
import type { Output } from "./output";
import type { Prompts } from "./prompt";

export interface Destructive {
	action: string;
	question: string;
	rerun: string;
	effects: unknown;
}

export const confirmDestructive = async (
	ctx: { output: Output; prompts: Prompts; yes: boolean },
	ask: Destructive,
): Promise<void> => {
	if (ctx.yes) return;
	if (!ctx.output.mode.interactive) {
		throw new CliError({
			reason: "confirmation_required",
			message: `Can't ${ask.action} without --yes in non-interactive mode.`,
			why: "Nothing was changed.",
			fix: { text: "Pass --yes, then run:", command: ask.rerun },
			data: { option: "--yes", effects: ask.effects },
		});
	}
	const ok = await ctx.prompts.confirm({
		option: "--yes",
		message: ask.question,
		initialValue: false,
	});
	if (!ok) throw canceled();
};
