import type { LLMsOptions } from "fumadocs-core/mdx-plugins";
import {
	type PlaceholderData,
	renderPlaceholder,
} from "fumadocs-core/mdx-plugins/remark-llms.runtime";

import { SITE_ORIGIN } from "./site";

const omit = new Set([
	"AgentOrderDemo",
	"ArchitectureFlow",
	"Cards",
	"CodeBlockTabsList",
	"ComponentPlayground",
	"ComponentPreview",
	"FrameworkPicker",
	"PreviewGrid",
	"SecretGenerator",
	"X402RouteDemo",
]);

function feature({ attributes }: PlaceholderData) {
	return `- ${attributes.title}. ${attributes.description}`;
}

function section({ attributes, children }: PlaceholderData) {
	return `**${attributes.title}**\n\n${children}`;
}

const components = {
	DocsHero: ({ attributes }) => String(attributes.summary),
	FeatureTile: feature,
	RailCard: feature,
	ApiEndpoint: ({ attributes }) =>
		`\`${attributes.method} ${attributes.path}\``,
	ApiMethodBadge: ({ attributes }) => String(attributes.method),
	ApiStatusBadge: ({ attributes }) => String(attributes.status),
	Callout({ attributes: { type, title }, children }) {
		const label = type === "warn" ? "Warning" : "Note";
		return `**${label}${title ? ` · ${title}` : ""}**\n\n${children}`;
	},
	CodeBlockTab: ({ attributes, children }) =>
		`**${attributes.value}**\n\n${children}`,
	StepItem: section,
	Accordion: section,
	a: ({ attributes, children }) => {
		const label = children.trim();
		const theme = String(attributes.className)
			.split(/\s+/)
			.includes("dark:block")
			? " (dark theme)"
			: "";
		return `[${label}${theme}](${attributes.href})`;
	},
	img: ({ attributes }) => String(attributes.alt ?? ""),
	code: ({ children }) => `\`${children}\``,
} satisfies Record<string, (data: PlaceholderData) => string>;

export const processedMarkdown: LLMsOptions = {
	mdxAsPlaceholder: Object.keys(components),
	filterElement(node) {
		if (node.type !== "mdxJsxFlowElement" && node.type !== "mdxJsxTextElement")
			return true;
		if (node.name && omit.has(node.name)) return false;
		return node.name && Object.hasOwn(components, node.name)
			? true
			: "children-only";
	},
};

export function renderMarkdown(text: string) {
	return renderPlaceholder(text, components);
}

export function markdownPageLink(title: string, url: string) {
	const label = title.replaceAll(/[\\`[\]]/g, "\\$&");
	return `[${label}](${SITE_ORIGIN}${url}.md)`;
}
