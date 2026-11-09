import { describe, expect, it } from "vitest";

import { lifecycles } from "../src/registry.js";

describe("lifecycles", () => {
	it("keys each lifecycle by its machine id and gives it a label", () => {
		for (const [key, lifecycle] of Object.entries(lifecycles)) {
			expect(lifecycle.graph().id).toBe(key);
			expect(lifecycle.name).toBe(key.replaceAll("_", " "));
		}
	});
});
