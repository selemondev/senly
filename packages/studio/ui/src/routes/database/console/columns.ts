/**
 * The console's header row, and the one definition of it. The grid keys its
 * sizing map and react-table keys its column model by `column.id`
 * (`components/data-grid.tsx:204-239`), and the export's json keys use the
 * same names, so the results view and all three export formats have to agree
 * on one list — hence a module of its own rather than a definition inside
 * either consumer.
 */

/**
 * A join can return two columns called `id`; a table cannot, which is why the
 * explorer never meets this. A repeat would make one drag resize two columns
 * and one json key swallow the other. The first occurrence keeps the bare
 * name — the common case reads unchanged — and later ones are numbered from
 * two, stepping over a suffix the statement already used itself.
 */
export const uniqueColumnNames = (columns: string[]): string[] => {
	const taken: Record<string, true> = {};
	const unique: string[] = [];
	for (const column of columns) {
		let candidate = column;
		let attempt = 1;
		while (taken[candidate] === true) {
			attempt += 1;
			candidate = `${column}#${attempt}`;
		}
		taken[candidate] = true;
		unique.push(candidate);
	}
	return unique;
};
