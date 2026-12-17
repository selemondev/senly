import type { TemplateContext, TemplateFile } from "./types";

export type SenlyUi = "@senly/react" | "@senly/vue" | "@senly/svelte";

export interface HostedPage {
	segment: "checkout" | "portal";
	name: "Checkout" | "Portal";
	component: "Checkout" | "CustomerPortal";
	merchant: boolean;
}

export const HOSTED_PAGES: readonly HostedPage[] = [
	{
		segment: "checkout",
		name: "Checkout",
		component: "Checkout",
		merchant: true,
	},
	{
		segment: "portal",
		name: "Portal",
		component: "CustomerPortal",
		merchant: false,
	},
];

export const pageFile = (
	path: string,
	content: string,
	ui: SenlyUi,
	hosted: HostedPage,
): TemplateFile => ({
	path,
	content,
	role: "page",
	dependencies: [ui],
	done: (before) => before.includes(`<${hosted.component}`),
	manual: content,
});

export const jsxExt = (ctx: TemplateContext): string =>
	ctx.ts ? "tsx" : "jsx";

export const clientType = (hosted: HostedPage): string =>
	`${hosted.component}Client`;

export const createClient = (hosted: HostedPage): string =>
	`create${hosted.component}Client`;

export const clientImport = (
	ctx: TemplateContext,
	hosted: HostedPage,
	ui: SenlyUi,
): string =>
	`import { ${hosted.component}, ${ctx.ts ? `type ${clientType(hosted)}, ` : ""}${createClient(hosted)} } from "${ui}";`;

export const merchantProp = (
	ctx: TemplateContext,
	hosted: HostedPage,
): string =>
	hosted.merchant ? ` merchant={{ name: ${JSON.stringify(ctx.appName)} }}` : "";

export const reactPageImports = (
	ctx: TemplateContext,
	hosted: HostedPage,
): string[] => [
	clientImport(ctx, hosted, "@senly/react"),
	'import "@senly/react/styles.css";',
	'import { useEffect, useState } from "react";',
];

export const reactPageBody = (
	ctx: TemplateContext,
	hosted: HostedPage,
): string => `  const [client, setClient] = useState${ctx.ts ? `<${clientType(hosted)} | null>` : ""}(null);

  useEffect(() => {
    const next = ${createClient(hosted)}({
      apiURL: ${JSON.stringify(ctx.basePath)},
      token,
    });
    setClient(next);
    return () => next.destroy();
  }, [token]);

  return (
    <main style={{ display: "grid", justifyItems: "center", padding: "2rem 1rem" }}>
      {client ? (
        <${hosted.component} client={client}${merchantProp(ctx, hosted)} />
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
		manual: `Add ssr: { ${NO_EXTERNAL} } to the Vite config in ${path}, so server rendering loads the CSS of the checkout and portal pages.`,
	};
};
