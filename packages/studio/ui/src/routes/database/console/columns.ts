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
 *
 * A `Set` rather than a `Record<string, true>` because the names come from
 * user SQL: `select 1 as "__proto__"` is legal, and on a plain object that
 * key writes through the inherited setter, so the name would never read back
 * as taken and the function would hand out the collision it exists to stop.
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
