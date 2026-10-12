import NumberFlowLite from "./vendor/number-flow/core/lite";

// Star re-exports only: Bun 1.4 drops the bindings of named `export { x } from` re-exports
// out of modules the package's `sideEffects` list marks side-effect free.
export default NumberFlowLite;
export * from "./vendor/number-flow/core/lite";
export * from "./vendor/number-flow/core/util/env";
