import { describe, expect, it } from "vitest";

import { internalLifecycles, lifecycles } from "../src/registry.js";

const registered = [
	...Object.entries(lifecycles),
	...Object.entries(internalLifecycles),
];

describe("lifecycles", () => {
	it("keys each lifecycle by its machine id and gives it a label", () => {
		for (const [key, lifecycle] of registered) {
			expect(lifecycle.graph().id).toBe(key);
			expect(lifecycle.name).toBe(key.replaceAll("_", " "));
		}
	});

	it("describes every move of every registered lifecycle", () => {
		for (const [key, lifecycle] of registered) {
			for (const state of lifecycle.graph().states) {
				for (const edge of state.on) {
					expect(
						edge.description?.trim() ?? "",
						`${key} ${state.status} ${edge.event} → ${edge.target}`,
					).not.toBe("");
				}
			}
		}
	});
});
