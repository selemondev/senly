/**
 * JSON rendered as code rather than as a wall of one colour. The palette is
 * in `json-code.css` — no caller picks a colour, and no other file in the
 * tree defines one.
 */
import type { ReactElement } from "react";

import { tokenizeJson } from "./json-tokens";

import "./json-code.css";

export const JsonCode = ({
	value,
	className,
}: {
	value: string;
	className?: string;
}): ReactElement => (
	<code
		className={
			className === undefined ? "senly-json" : `senly-json ${className}`
		}
	>
		{tokenizeJson(value).map((token, index) => {
			if (token.kind === "plain") return token.text;
			return (
				// Tokens are positional: the index is the identity.
				// biome-ignore lint/suspicious/noArrayIndexKey: positional tokens
				<span key={index} className={`senly-json__${token.kind}`}>
					{token.text}
				</span>
			);
		})}
	</code>
);
