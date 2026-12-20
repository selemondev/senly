export function fill(
	template: string,
	values: Record<string, string | number>,
) {
	return template.replace(/\{(\w+)\}/g, (match, key: string) =>
		Object.hasOwn(values, key) ? String(values[key]) : match,
	);
}

export function plural(
	rules: Intl.PluralRules,
	count: number,
	one: string,
	other: string,
) {
	return rules.select(count) === "one" ? one : other;
}
