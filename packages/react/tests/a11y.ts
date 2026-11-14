import axe from "axe-core";
import { expect } from "vitest";

export async function expectNoAxeViolations(root: Element) {
	const others = Array.from(document.body.children, (element) => ({
		element,
		marker: document.createComment("a11y-isolated"),
	})).filter(({ element }) => !element.contains(root));
	for (const { element, marker } of others) element.replaceWith(marker);
	try {
		const { violations } = await axe.run(root, {
			runOnly: {
				type: "tag",
				values: [
					"wcag2a",
					"wcag2aa",
					"wcag21a",
					"wcag21aa",
					"wcag22aa",
					"best-practice",
				],
			},
			rules: { "color-contrast": { enabled: false } },
		});
		expect(
			violations.map(
				({ id, help, nodes }) =>
					`${id}: ${help} (${nodes.map((node) => node.target.join(" ")).join(", ")})`,
			),
		).toEqual([]);
	} finally {
		for (const { element, marker } of others) marker.replaceWith(element);
	}
}
