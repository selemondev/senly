// Vendored from barvian/number-flow@c5906cf packages/number-flow/src/util/types.ts (MIT, see LICENSE.md).
export type Mutable<T> = {
	-readonly [P in keyof T]: T[P]
}
