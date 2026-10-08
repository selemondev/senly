/** Replaces each `{token}` with its value; tokens without a value are left as written. */
export function fill(
	template: string,
	values: Record<string, string | number>,
) {
	return template.replace(/\{(\w+)\}/g, (match, key: string) =>
		key in values ? String(values[key]) : match,
	);
}

/** Picks the `xOne` or `xOther` label for `count` by the locale's plural rules. */
export function plural(
	rules: Intl.PluralRules,
	count: number,
	one: string,
	other: string,
) {
	return rules.select(count) === "one" ? one : other;
}
