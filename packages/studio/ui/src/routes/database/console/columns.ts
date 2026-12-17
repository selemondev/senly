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
