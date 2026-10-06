import { describe, expect, it } from "vitest";

import { run } from "../../src/core/exec";

describe("run", () => {
	it("writes input to the child's stdin", async () => {
		const result = await run(
			process.execPath,
			["-e", "process.stdin.pipe(process.stdout)"],
			{
				cwd: process.cwd(),
				input: "line one\nline | two & `three`\n",
				shell: false,
			},
		);
		expect(result).toEqual({
			code: 0,
			stdout: "line one\nline | two & `three`\n",
			stderr: "",
		});
	});

	it("passes an argument with newlines and shell characters intact without a shell", async () => {
		const arg = 'a\nb | c & `d` "e"';
		const result = await run(
			process.execPath,
			["-e", "process.stdout.write(process.argv[1])", arg],
			{ cwd: process.cwd(), shell: false },
		);
		expect(result.stdout).toBe(arg);
	});
});
