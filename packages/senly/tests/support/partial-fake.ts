export type Fake<T> = T extends (...args: infer A) => infer R
	? (...args: A) => Fake<R>
	: T extends Promise<infer V>
		? Promise<Fake<V>>
		: T extends readonly (infer E)[]
			? readonly Fake<E>[]
			: T extends object
				? { [K in keyof T]?: Fake<T[K]> }
				: T;

// SAFETY: callers list only the members the code under test reads; it never touches the rest.
export const partialFake = <T>(members: Fake<T>): T => members as T;
