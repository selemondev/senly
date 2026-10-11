import type { Endpoint } from "better-call";
export type FilteredAPI<API> = Omit<
	API,
	API extends { [key in infer K]: Endpoint }
		? K extends string
			? API[K]["options"]["metadata"] extends { scope: "http" }
				? K
				: never
			: never
		: never
>;

export type InferAPI<API> = FilteredAPI<API>;
