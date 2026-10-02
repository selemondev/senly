/**
 * Numbers repeated names from `#2` so a join's duplicate columns don't share a resize or json key.
 * A Set, not an object, because user SQL can alias a column `__proto__`.
 */
export const uniqueColumnNames = (columns: string[]): string[] => {
	const taken = new Set<string>();
	const unique: string[] = [];
	for (const column of columns) {
		let candidate = column;
		let attempt = 1;
		while (taken.has(candidate)) {
			attempt += 1;
			candidate = `${column}#${attempt}`;
		}
		taken.add(candidate);
		unique.push(candidate);
	}
	return unique;
};
