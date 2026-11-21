type Callable = (...args: unknown[]) => unknown;
type Kind = "describe" | "test";

// Trade-off: Bun has no current-test-name API, so this replaces the bun:test exports before any file imports them, at the cost of one proxy call per registration.
const bunTest = require("bun:test") as Record<string, unknown> & {
	beforeEach: (hook: () => void) => void;
	expect: object;
};

let describePath: readonly string[] = [];
let current: string | undefined;

const wrapBody = (kind: Kind, name: unknown, body: Callable): Callable => {
	const path = [
		...describePath,
		typeof name === "function" ? name.name : String(name),
	];
	const wrapper =
		kind === "test"
			? function (this: unknown, ...args: unknown[]) {
					current = path.join(" > ");
					// oxlint-disable-next-line anti-slop/no-reflect-apply -- forwards the test body with Bun's receiver and done callback.
					return Reflect.apply(body, this, args);
				}
			: function (this: unknown, ...args: unknown[]) {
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

const track = (kind: Kind, fn: Callable, receiver: unknown): Callable =>
	new Proxy(fn, {
		apply(target, _thisArg, args: unknown[]) {
			const bodyIndex = args.findIndex(
				(arg, index) => index > 0 && typeof arg === "function",
			);
			const named =
				typeof args[0] === "string" || typeof args[0] === "function";
			const forwarded =
				named && bodyIndex > 0
					? args.map((arg, index) =>
							index === bodyIndex
								? wrapBody(kind, args[0], arg as Callable)
								: arg,
						)
					: args;
			// oxlint-disable-next-line anti-slop/no-reflect-apply -- calls Bun's registrar on the object it was read from.
			const result: unknown = Reflect.apply(target, receiver, forwarded);
			return typeof result === "function"
				? track(kind, result as Callable, undefined)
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
			return typeof value === "function" && !fixed
				? track(kind, value as Callable, target)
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
	bunTest[name] = track(kind, bunTest[name] as Callable, undefined);
}

bunTest.beforeEach(() => {
	current = undefined;
});

Object.assign(bunTest.expect, {
	getState: () => ({ currentTestName: current }),
});
