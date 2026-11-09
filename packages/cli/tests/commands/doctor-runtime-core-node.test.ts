import { describe, expect, it } from "vitest";

import { checkRuntime } from "../../src/commands/doctor";

describe("checkRuntime", () => {
	it("fails Node 21.7.3, which lacks the Promise.withResolvers that @senly/core's Daraja client calls", () => {
		expect(checkRuntime({ node: "21.7.3" }).status).toBe("fail");
	});
});
