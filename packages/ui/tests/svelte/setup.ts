import { afterEach, beforeEach } from "bun:test";

import { plugin } from "bun";
import { compile, compileModule, VERSION } from "svelte/compiler";

import { cachedTransform } from "../../../../tools/test/transform-cache";
import { useHappyDom } from "../../../../tools/test/vitest-compat";

const generate = useHappyDom(true) ? "client" : "server";
const typescript = new Bun.Transpiler({ loader: "ts" });

plugin({
	name: "svelte",
	setup(build) {
		build.onLoad({ filter: /\.svelte$/ }, async ({ path }) => {
			const source = await Bun.file(path).text();
			return {
				contents: cachedTransform(
					`svelte ${VERSION} ${generate} ${path}\n${source}`,
					() =>
						compile(source, {
							filename: path,
							generate,
							dev: true,
							css: "external",
						}).js.code,
				),
				loader: "js",
			};
		});
		build.onLoad({ filter: /\.svelte\.[jt]s$/ }, async ({ path }) => {
			const source = await Bun.file(path).text();
			return {
				contents: cachedTransform(
					`svelte ${VERSION} ${generate} ${path}\n${source}`,
					() =>
						compileModule(
							path.endsWith(".ts") ? typescript.transformSync(source) : source,
							{ filename: path, generate, dev: true },
						).js.code,
				),
				loader: "js",
			};
		});
	},
});

if (generate === "client") {
	// Trade-off: imported after happy-dom registers, so @testing-library/dom binds `screen` to the real document.
	const { act, cleanup, setup } = await import("@testing-library/svelte");
	beforeEach(async () => {
		await setup();
	});
	afterEach(async () => {
		await act();
		cleanup();
	});
}
