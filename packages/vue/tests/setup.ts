import { plugin } from "bun";
import ts from "typescript";
import {
	compileScript,
	compileTemplate,
	parse,
	registerTS,
} from "vue/compiler-sfc";

import { useHappyDom } from "../../../tools/test/vitest-compat";

const ssr = !useHappyDom(true);
const renderName = ssr ? "ssrRender" : "render";
// Trade-off: the package pins TypeScript 6 while compiler-sfc's types name the hoisted TypeScript 7, so the loader is cast.
registerTS(() => ts as unknown as ReturnType<Parameters<typeof registerTS>[0]>);

plugin({
	name: "vue",
	setup(build) {
		build.onLoad({ filter: /\.vue$/ }, async ({ path }) => {
			const { descriptor, errors } = parse(await Bun.file(path).text(), {
				filename: path,
			});
			if (errors.length > 0) throw errors[0];
			const id = Bun.hash(path).toString(16).slice(0, 8);
			const scoped = descriptor.styles.some((style) => style.scoped);
			const lang = descriptor.scriptSetup?.lang ?? descriptor.script?.lang;
			const script =
				descriptor.script || descriptor.scriptSetup
					? compileScript(descriptor, {
							id,
							isProd: false,
							inlineTemplate: false,
							genDefaultAs: "_sfc_main",
						})
					: undefined;
			const template = descriptor.template
				? compileTemplate({
						id,
						filename: path,
						source: descriptor.template.content,
						ast: descriptor.template.ast ?? undefined,
						scoped,
						slotted: descriptor.slotted,
						isProd: false,
						ssr,
						ssrCssVars: descriptor.cssVars,
						compilerOptions: {
							scopeId: scoped ? `data-v-${id}` : undefined,
							bindingMetadata: script?.bindings,
							expressionPlugins: lang === "ts" ? ["typescript"] : [],
						},
					})
				: undefined;
			if (template && template.errors.length > 0) throw template.errors[0];
			const contents = [
				script ? script.content : "const _sfc_main = {};",
				template
					? template.code.replace(
							/\nexport (function|const) (render|ssrRender)/,
							"\n$1 _sfc_$2",
						)
					: "",
				template ? `_sfc_main.${renderName} = _sfc_${renderName};` : "",
				scoped ? `_sfc_main.__scopeId = "data-v-${id}";` : "",
				`_sfc_main.__file = ${JSON.stringify(path)};`,
				"export default _sfc_main;",
			].join("\n");
			return { contents, loader: lang === "ts" ? "ts" : "js" };
		});
	},
});
