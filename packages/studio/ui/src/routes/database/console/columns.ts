/**
 * The console's header row, and the one definition of it: the grid, the
 * column model and the json export all key on these names, so the results
 * view and all three export formats have to agree on one list.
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
