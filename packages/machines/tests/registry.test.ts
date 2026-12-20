import { describe, expect, it } from "vitest";

import * as machines from "../src/index.js";
import { internalLifecycles, lifecycles } from "../src/registry.js";

const registered = [
	...Object.entries(lifecycles),
	...Object.entries(internalLifecycles),
];

describe("lifecycles", () => {
	it("registers every lifecycle exported by the package", () => {
		const registeredSet = new Set<unknown>(
			registered.map(([, lifecycle]) => lifecycle),
		);
		const unregistered = Object.entries(machines)
			.filter(
				([name]) => name !== "defineLifecycle" && name.endsWith("Lifecycle"),
			)
			.filter(([, value]) => !registeredSet.has(value))
			.map(([name]) => name);

		expect(unregistered).toEqual([]);
	});

	it("keys each lifecycle by its machine id and gives it a label", () => {
		for (const [key, lifecycle] of registered) {
			expect(lifecycle.graph().id).toBe(key);
			expect(lifecycle.name).toBe(key.replaceAll("_", " "));
		}
	});

	it("marks every state with no outgoing transitions as final", () => {
		const unmarked = registered.flatMap(([key, lifecycle]) =>
			lifecycle
				.graph()
				.states.filter((state) => state.on.length === 0 && !state.final)
				.map((state) => `${key}:${state.status}`),
		);

		expect(unmarked).toEqual([]);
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
