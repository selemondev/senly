import { describe, expect, test } from "vitest";

import { collectPluginGraph } from "@/core/plugins/collect";
import { defineSenlyPlugin } from "@/core/plugins/types";
import { validatePluginGraph } from "@/core/plugins/validate";

describe("plugin namespaces that collide with Senly instance members", () => {
	test("refuses a plugin with id 'logger', whose namespace would replace senly.logger", () => {
		const graph = collectPluginGraph([
			defineSenlyPlugin({ id: "logger", endpoints: () => ({}) }),
		]);

		expect(() => validatePluginGraph(graph, new Set())).toThrow(
			"Namespace 'logger' conflicts with an existing namespace",
		);
	});
});
