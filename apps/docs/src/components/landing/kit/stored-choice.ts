export interface StoredChoice<T extends string> {
	key: string;
	values: readonly T[];
	is: (value: unknown) => value is T;
	script: string;
	css: string;
	variant: (item: T, fallback: T) => Record<string, string | undefined>;
}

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
