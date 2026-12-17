import { describe, expect, it } from "vitest";

import { CliError } from "../../src/core/errors";
import { detectMode } from "../../src/core/mode";
import { createPrompts } from "../../src/core/prompt";
import { useNpxRunner } from "../npx-runner";

useNpxRunner();

const nonInteractive = createPrompts(
	detectMode({
		json: false,
		nonInteractive: true,
		color: false,
		debug: false,
		env: {},
		stdin: {},
		stdout: {},
		stderr: {},
	}),
);

type PromptResult = string | boolean | string[];

const failure = async (run: () => Promise<PromptResult>): Promise<CliError> => {
	try {
		await run();
	} catch (error) {
		if (error instanceof CliError) return error;
		throw error;
	}
	throw new Error("expected the prompt to fail");
};

describe("prompts without a terminal", () => {
	it("fails a text prompt with exit 2 and names the option that answers it", async () => {
		const error = await failure(() =>
			nonInteractive.text({
				message: "Which name?",
				option: "--name",
				hint: "<NAME>",
			}),
		);
		expect(error).toMatchObject({
			reason: "missing_input",
			exit: 2,
			message: "Can't continue without --name in non-interactive mode.",
			data: { option: "--name" },
		});
		expect(error.fix?.command).toBe("npx @senly/cli --name <NAME>");
	});

	it("fails a confirmation with confirmation_required naming --yes", async () => {
		const error = await failure(() =>
			nonInteractive.confirm({ message: "Write 4 files?", option: "--yes" }),
		);
		expect(error).toMatchObject({ reason: "confirmation_required", exit: 2 });
		expect(error.data).toEqual({ option: "--yes" });
	});

	it("fails select, multiselect and password prompts the same way", async () => {
		for (const run of [
			() =>
				nonInteractive.select({
					message: "Which framework?",
					option: "--framework",
					options: [{ value: "next" }],
				}),
			() =>
				nonInteractive.multiselect({
					message: "Which agents?",
					option: "--agents",
					options: [{ value: "claude" }],
				}),
			() => nonInteractive.password({ message: "Secret?", option: "--secret" }),
		]) {
			expect(await failure(run)).toMatchObject({ exit: 2 });
		}
	});

	it("lets the caller choose the reason and the rerun command", async () => {
		const error = await failure(() =>
			nonInteractive.text({
				message: "Which framework?",
				option: "--framework",
				reason: "missing_framework",
				rerun: "npx @senly/cli init",
			}),
		);
		expect(error.reason).toBe("missing_framework");
		expect(error.fix?.command).toBe("npx @senly/cli init --framework");
	});
});
