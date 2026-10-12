// Vendored from barvian/number-flow@c5906cf packages/number-flow/src/plugins/index.ts (MIT, see LICENSE.md).
import type NumberFlowLite from '../lite'
import type { Digit } from '../lite'
import type { Data } from '../formatter'

export type Plugin = {
	onUpdate?(data: Data, prev: Data, context: NumberFlowLite): void
	getDelta?(value: number, prev: number, context: Digit): number | void
}

export { continuous } from './continuous'
