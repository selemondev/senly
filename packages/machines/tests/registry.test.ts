import { describe, expect, it } from "vitest";

import { lifecycles } from "../src/registry.js";

describe("lifecycles", () => {
	it("keys each lifecycle by its machine id and gives it a label", () => {
		for (const [key, lifecycle] of Object.entries(lifecycles)) {
			expect(lifecycle.graph().id).toBe(key);
			expect(lifecycle.name).toBe(key.replaceAll("_", " "));
		}
	});

	it("describes every move of every registered lifecycle", () => {
		for (const [key, lifecycle] of Object.entries(lifecycles)) {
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
