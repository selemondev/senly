// A single-slot store, correct only because the demo worker never runs two handlers that use it at once.
export class AsyncLocalStorage<T> {
	#store: T | undefined;

	getStore(): T | undefined {
		return this.#store;
	}

	run<R>(store: T, fn: (...args: unknown[]) => R, ...args: unknown[]): R {
		const previous = this.#store;
		this.#store = store;
		let result: R;
		try {
			result = fn(...args);
		} catch (error) {
			this.#store = previous;
			throw error;
		}
		if (result instanceof Promise) {
			return result.finally(() => {
				this.#store = previous;
			}) as R;
		}
		this.#store = previous;
		return result;
	}

	enterWith(store: T): void {
		this.#store = store;
	}

	exit<R>(fn: () => R): R {
		const previous = this.#store;
		this.#store = undefined;
		try {
			return fn();
		} finally {
			this.#store = previous;
		}
	}

	disable(): void {
		this.#store = undefined;
	}
}

export default { AsyncLocalStorage };
