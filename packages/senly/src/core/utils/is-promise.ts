/**
 * Refactor notes:
 * - Collapsed the promise guard to a single expression.
 * - Kept runtime behavior unchanged.
 */
export const isPromise = (obj?: unknown): obj is Promise<unknown> =>
	!!obj &&
	(typeof obj === "object" || typeof obj === "function") &&
	typeof (obj as Promise<unknown>).then === "function";
