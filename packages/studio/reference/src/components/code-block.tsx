import { useRenderContext } from "fumadocs-openapi";
import { CodeBlock, Pre } from "fumadocs-ui/components/codeblock";
import type { CodeBlockProps } from "fumadocs-ui/components/codeblock";
import { DynamicCodeBlock } from "fumadocs-ui/components/dynamic-codeblock.core";
import { type ComponentProps, createContext, use } from "react";

export const MAX_HIGHLIGHT_LENGTH = 50_000;

export const ResponseBodyLanguage = createContext<string | undefined>(
	undefined,
);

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
	if (shiki === undefined) {
		return (
			<CodeBlock {...props.codeblock}>
				<Pre>
					<code>{props.code}</code>
				</Pre>
			</CodeBlock>
		);
	}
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

export const InlineHighlight = (props: { lang: string; code: string }) => {
	const { shiki, shikiOptions } = useRenderContext();
	if (shiki === undefined) {
		return (
			<InlinePre>
				<InlineCode>{props.code}</InlineCode>
			</InlinePre>
		);
	}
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
