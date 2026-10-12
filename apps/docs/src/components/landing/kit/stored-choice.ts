// No "use client": the head script, styles and guard run on the server; the hook is in use-stored-choice.ts.

export interface StoredChoice<T extends string> {
	/** Storage key, and the `tab-group` of the matching docs code tabs, so both share one choice. */
	key: string;
	values: readonly T[];
	is: (value: unknown) => value is T;
	/** Head script that copies the stored choice to `<html data-{attribute}>` before first paint. */
	script: string;
	/** Head styles that hide every pre-hydration variant except the stored (or default) one. */
	css: string;
	/** Marks one of the copies a component renders per value until it has read the stored choice. */
	variant: (item: T, fallback: T) => Record<string, string | undefined>;
}

/**
 * A visitor preference kept in localStorage under `key`. Until hydration, components render one copy
 * per value; `script` and `css` show the stored one, so hydrating to it changes nothing on screen.
 */
export function createStoredChoice<const T extends string>({
	key,
	values,
	attribute,
}: {
	key: string;
	values: readonly T[];
	attribute: string;
}): StoredChoice<T> {
	const root = `data-${attribute}`;
	const marker = `data-${attribute}-variant`;
	const hidden = [
		`:root:not([${root}]) [${marker}]:not([data-default])`,
		...values.map(
			(value) =>
				`:root[${root}]:not([${root}="${value}"]) [${marker}="${value}"]`,
		),
	];
	return {
		key,
		values,
		is: (value): value is T => values.some((item) => item === value),
		script: `try{var v=localStorage.getItem(${JSON.stringify(key)});if(${JSON.stringify(values)}.indexOf(v)>=0)document.documentElement.dataset.${attribute}=v}catch(e){}`,
		css: `${hidden.join(",")}{display:none}`,
		variant: (item, fallback) => ({
			[marker]: item,
			"data-default": item === fallback ? "" : undefined,
		}),
	};
}
