import { iconifyMark } from "../landing/ecosystem-logos";

function svgIcon(name: string): string {
	const mark = iconifyMark(name);
	return `<svg aria-hidden="true" viewBox="${mark.viewBox}" width="14" height="14">${mark.body}</svg>`;
}

const TS = svgIcon("typescript-icon");
const REACT = svgIcon("react");
const JS = svgIcon("javascript");
const CSS = svgIcon("css-3");
const HTML = svgIcon("html-5");
const VUE = svgIcon("vue");
const SVELTE = svgIcon("svelte-icon");
const BASH = svgIcon("bash-icon");
const JSON_ICON = svgIcon("json");

export const COLORED_CODE_ICONS = {
	ts: TS,
	typescript: TS,
	tsx: REACT,
	js: JS,
	javascript: JS,
	jsx: REACT,
	css: CSS,
	html: HTML,
	vue: VUE,
	svelte: SVELTE,
	bash: BASH,
	sh: BASH,
	shell: BASH,
	zsh: BASH,
	json: JSON_ICON,
	jsonc: JSON_ICON,
} satisfies Record<string, string>;
