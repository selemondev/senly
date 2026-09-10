import { describe, expect, it } from "vitest";

import { createBrowserOpener } from "../src/server/opener";

describe("browser opener", () => {
	it("spawns the platform opener with the url", async () => {
		const commands: Array<{ cmd: string; args: string[] }> = [];
		const opener = createBrowserOpener(async (cmd, args) => {
			commands.push({ cmd, args });
		});
		await opener.open("http://127.0.0.1:4983/#token=abc");
		expect(commands).toHaveLength(1);
		expect(commands[0]?.args).toContain("http://127.0.0.1:4983/#token=abc");
	});
});
