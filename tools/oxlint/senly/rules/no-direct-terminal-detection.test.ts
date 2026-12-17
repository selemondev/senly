import { RuleTester } from "oxlint/plugins-dev";

import { noDirectTerminalDetectionRule } from "./no-direct-terminal-detection.ts";

const tester = new RuleTester({
	languageOptions: { parserOptions: { lang: "ts" } },
});

tester.run(
	"senly/no-direct-terminal-detection",
	noDirectTerminalDetectionRule,
	{
		valid: [
			"const interactive = mode.interactive;",
			"const ci = process.env.CIRCLECI;",
			"const home = process.env.HOME;",
			"const ci = env.CI;",
		],
		invalid: [
			{
				code: "const tty = process.stdin.isTTY;",
				errors: [{ messageId: "isTTY" }],
			},
			{
				code: "const tty = process.stderr['isTTY'] === true;",
				errors: [{ messageId: "isTTY" }],
			},
			{
				code: "const ci = process.env.CI;",
				errors: [{ messageId: "ci" }],
			},
			{
				code: "const ci = process.env['CI'];",
				errors: [{ messageId: "ci" }],
			},
		],
	},
);
