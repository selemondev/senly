import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { checkAtEveryCaseEnd } from "@/test-support/case-invariants";

describe("the end-of-case hook in vitest.config.ts", () => {
	const ended: string[] = [];
	let stop = () => {};

	beforeAll(() => {
		stop = checkAtEveryCaseEnd(async (testName) => {
			ended.push(testName);
		});
	});

	afterAll(() => {
		stop();
	});

	it("runs the registered checks after this case", () => {
		expect(ended).toEqual([]);
	});

	it("has run them once, with the name of the case before", () => {
		expect(ended).toEqual([
			"the end-of-case hook in vitest.config.ts > runs the registered checks after this case",
		]);
	});
});
