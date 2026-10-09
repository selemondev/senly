import { useRenderContext } from "fumadocs-openapi/ui";
import type { CodeBlockProps } from "fumadocs-ui/components/codeblock";
import { DynamicCodeBlock } from "fumadocs-ui/components/dynamic-codeblock.core";
import { type ComponentProps, createContext, use } from "react";

/** Code longer than this renders as plain text: Shiki runs on the main thread and stalls the page on huge bodies. */
export const MAX_HIGHLIGHT_LENGTH = 50_000;

/** Language of the playground response body being rendered, set by the result panel. */
export const ResponseBodyLanguage = createContext<string | undefined>(
	undefined,
);

/**
 * Fumadocs' code block, except that a playground response body keeps its language past
 * Fumadocs' own 5,000-character cutoff (it renders larger bodies as "text").
 */
export const ReferenceCodeBlock = (props: {
	lang: string;
	code: string;
	codeblock?: CodeBlockProps;
}) => {
	const { shiki, shikiOptions } = useRenderContext();
	const responseLanguage = use(ResponseBodyLanguage);
	const lang =
		props.lang === "text" &&
		responseLanguage !== undefined &&
		props.code.length <= MAX_HIGHLIGHT_LENGTH
			? responseLanguage
			: props.lang;
	return (
		<DynamicCodeBlock
			highlighter={() => shiki.getOrInit()}
			options={shikiOptions}
			lang={lang}
			code={props.code}
			codeblock={props.codeblock}
		/>
	);
};

const InlinePre = (props: ComponentProps<"pre">) => (
	// `not-fumadocs-codeblock` opts out of the code block chrome (line padding); the inline
	// `code.shiki` rule still applies the theme's token colours in both themes.
	<pre
		className="not-fumadocs-codeblock overflow-x-auto font-mono text-xs whitespace-pre-wrap [overflow-wrap:anywhere]"
		translate="no"
	>
		{props.children}
	</pre>
);

const InlineCode = (props: ComponentProps<"code">) => (
	<code className="shiki flex flex-col">{props.children}</code>
);

/** Syntax-coloured code without the code block frame, for compact rows such as event-stream frames. */
export const InlineHighlight = (props: { lang: string; code: string }) => {
	const { shiki, shikiOptions } = useRenderContext();
	return (
		<DynamicCodeBlock
			highlighter={() => shiki.getOrInit()}
			options={{
				...shikiOptions,
				components: { pre: InlinePre, code: InlineCode },
			}}
			lang={props.code.length <= MAX_HIGHLIGHT_LENGTH ? props.lang : "text"}
			code={props.code}
		/>
	);
};
