export const isPromise = (obj?: unknown): obj is Promise<unknown> =>
	obj instanceof Object && "then" in obj && obj.then instanceof Function;
