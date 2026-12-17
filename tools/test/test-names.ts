import type { beforeEach, expect } from "bun:test";

type Kind = "describe" | "test";
type Registrar = "describe" | "xdescribe" | "test" | "it" | "xtest" | "xit";

// Trade-off: Bun has no current-test-name API, so this replaces the bun:test exports before any file imports them, at the cost of one proxy call per registration.
const bunTest: Record<Registrar, Function> & {
	beforeEach: typeof beforeEach;
	expect: typeof expect;
} = require("bun:test");

let describePath: readonly string[] = [];
let current: string | undefined;

const wrapBody = (kind: Kind, label: string, body: Function): Function => {
	const path = [...describePath, label];
	const wrapper =
		kind === "test"
			? function (this: void, ...args: unknown[]) {
					current = path.join(" > ");
					// oxlint-disable-next-line anti-slop/no-reflect-apply -- forwards the test body with Bun's receiver and done callback.
					return Reflect.apply(body, this, args);
				}
			: function (this: void, ...args: unknown[]) {
					const outer = describePath;
					describePath = path;
					try {
						// oxlint-disable-next-line anti-slop/no-reflect-apply -- forwards the describe body with Bun's receiver.
						return Reflect.apply(body, this, args);
					} finally {
						describePath = outer;
					}
				};
	return Object.defineProperty(wrapper, "length", { value: body.length });
};

const track = (
	kind: Kind,
	fn: Function,
	receiver: Function | undefined,
): Function =>
	new Proxy(fn, {
		apply(target, _thisArg, args: unknown[]) {
			const [name] = args;
			const text = String(name);
			const label =
				name instanceof Function ? name.name : text === name ? text : undefined;
			const bodyIndex = args.findIndex(
				(arg, index) => index > 0 && arg instanceof Function,
			);
			const forwarded =
				label !== undefined && bodyIndex > 0
					? args.map((arg, index) =>
							index === bodyIndex && arg instanceof Function
								? wrapBody(kind, label, arg)
								: arg,
						)
					: args;
			// oxlint-disable-next-line anti-slop/no-reflect-apply -- calls Bun's registrar on the object it was read from.
			const result: unknown = Reflect.apply(target, receiver, forwarded);
			return result instanceof Function
				? track(kind, result, undefined)
				: result;
		},
		get(target, property) {
			// oxlint-disable-next-line anti-slop/no-reflect-get -- modifiers such as skipIf and each are read by name.
			const value: unknown = Reflect.get(target, property, target);
			const descriptor = Object.getOwnPropertyDescriptor(target, property);
			const fixed =
				descriptor !== undefined &&
				!descriptor.configurable &&
				!descriptor.writable;
			return value instanceof Function && !fixed
				? track(kind, value, target)
				: value;
		},
	});

for (const [name, kind] of [
	["describe", "describe"],
	["xdescribe", "describe"],
	["test", "test"],
	["it", "test"],
	["xtest", "test"],
	["xit", "test"],
] as const) {
	bunTest[name] = track(kind, bunTest[name], undefined);
}

bunTest.beforeEach(() => {
	current = undefined;
});

Object.assign(bunTest.expect, {
	getState: () => ({ currentTestName: current }),
});
