import type { TemplateContext, TemplateFile } from "./types";

export type CheckoutUi = "@senly/react" | "@senly/vue" | "@senly/svelte";

export const pageFile = (
	path: string,
	content: string,
	ui: CheckoutUi,
): TemplateFile => ({
	path,
	content,
	role: "page",
	dependencies: [ui],
	done: (before) => before.includes("<Checkout"),
	manual: content,
});

export const jsxExt = (ctx: TemplateContext): string =>
	ctx.ts ? "tsx" : "jsx";

export const reactCheckoutImports = (ctx: TemplateContext): string[] => [
	`import { Checkout, ${ctx.ts ? "type CheckoutClient, " : ""}createCheckoutClient } from "@senly/react";`,
	'import "@senly/react/styles.css";',
	'import { useEffect, useState } from "react";',
];

export const reactCheckoutBody = (
	ctx: TemplateContext,
): string => `  const [client, setClient] = useState${ctx.ts ? "<CheckoutClient | null>" : ""}(null);

  useEffect(() => {
    const next = createCheckoutClient({
      apiURL: ${JSON.stringify(ctx.basePath)},
      token,
    });
    setClient(next);
    return () => next.destroy();
  }, [token]);

  return (
    <main style={{ display: "grid", justifyItems: "center", padding: "2rem 1rem" }}>
      {client ? (
        <Checkout client={client} merchant={{ name: ${JSON.stringify(ctx.appName)} }} />
      ) : null}
    </main>
  );
`;

const REACT_UI_PACKAGES = ['"@senly/react"', '"@senly/ui"'];

const NO_EXTERNAL = `noExternal: [${REACT_UI_PACKAGES.join(", ")}]`;

const HAS_REACT_UI = /["']@senly\/react["']/;

const CONFIG_OPEN =
	/defineConfig\(\s*(?:(?:async\s*)?\([^)]*\)\s*=>\s*\(?\s*)?\{/;

const insertAfter = (
	source: string,
	match: RegExpExecArray,
	text: string,
): string => {
	const at = match.index + match[0].length;
	const indent = /^[ \t]*\n([ \t]+)/.exec(source.slice(at))?.[1] ?? "  ";
	return `${source.slice(0, at)}\n${indent}${text}${source.slice(at)}`;
};

export const addSsrNoExternal = (source: string): string | null => {
	if (HAS_REACT_UI.test(source)) return source;
	const noExternal = /\bnoExternal:\s*\[/.exec(source);
	if (noExternal !== null) {
		const at = noExternal.index + noExternal[0].length;
		const rest = source.slice(at);
		const empty = /^\s*\]/.test(rest);
		return `${source.slice(0, at)}${REACT_UI_PACKAGES.join(", ")}${empty ? "" : ", "}${rest.trimStart()}`;
	}
	if (/\bnoExternal\b/.test(source)) return null;
	const ssr = /\bssr:\s*\{/.exec(source);
	if (ssr !== null) return insertAfter(source, ssr, `${NO_EXTERNAL},`);
	const open = CONFIG_OPEN.exec(source);
	if (open === null) return null;
	return insertAfter(source, open, `ssr: { ${NO_EXTERNAL} },`);
};

export const viteSsrFile = (ctx: TemplateContext): TemplateFile => {
	const path = `vite.config.${ctx.ts ? "ts" : "js"}`;
	return {
		path,
		content: "",
		role: "mount",
		dependencies: [],
		done: (before) => HAS_REACT_UI.test(before),
		patch: addSsrNoExternal,
		patchOnly: true,
		manual: `Add ssr: { ${NO_EXTERNAL} } to the Vite config in ${path}, so server rendering loads the checkout page's CSS.`,
	};
};
