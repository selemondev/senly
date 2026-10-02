/**
 * One filter a list applies, as the reader would say it. `value` is already
 * the display label or customer name, never a raw enum or id; a `term` is
 * text the reader typed and is quoted back to them.
 */
export type ListFilter = {
	kind: "term" | "value";
	label: string;
	value: string;
};

export type EmptyFilterCopy = {
	title: string;
	body: string;
	action: "Clear filters";
};

const LIST = new Intl.ListFormat("en-US", {
	style: "long",
	type: "conjunction",
});

const quoted = (value: string): string => `“${value}”`;

/** The filtered-empty state every list shows; null when nothing filters it. */
export const emptyFilterCopy = (
	plural: string,
	filters: readonly ListFilter[],
): EmptyFilterCopy | null => {
	if (filters.length === 0) return null;
	const term = filters.find((filter) => filter.kind === "term");
	const parts = filters.map((filter) =>
		filter.kind === "term"
			? `${filter.label} ${quoted(filter.value)}`
			: `${filter.label} ${filter.value}`,
	);
	return {
		title:
			term === undefined
				? `No ${plural} match these filters`
				: `No ${plural} match ${quoted(term.value)}`,
		body: `Filtered by ${LIST.format(parts)}.`,
		action: "Clear filters",
	};
};
