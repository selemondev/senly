import { Button } from "@senly/ui/button";
import { Card } from "@senly/ui/card";
import { useState } from "react";
import type { ReactElement } from "react";

import {
	JSON_COLLAPSED_LINES,
	jsonLineCount,
	jsonText,
} from "../lib/detail-copy";
import { CopyIcon, useCopy } from "../routes/customers/copy";
import { JsonCode } from "./json-code";

export type JsonSection = { label: string; value: unknown };

/** A lone block's label is the card title, so its actions share the title row. */
const JsonBlock = ({
	label,
	text,
	asCardTitle,
}: {
	label: string;
	text: string;
	asCardTitle: boolean;
}): ReactElement => {
	const [expanded, setExpanded] = useState(false);
	const [copied, copy] = useCopy();
	const lines = jsonLineCount(text);
	const collapsible = lines > JSON_COLLAPSED_LINES;
	const noun = label.toLowerCase();
	return (
		<section
			className={
				asCardTitle
					? "domain-json-section domain-json-section--card"
					: "domain-json-section"
			}
			aria-label={label}
		>
			<div className="domain-json-section__head">
				{asCardTitle ? (
					<h2 className="domain-card__title">{label}</h2>
				) : (
					<h3 className="domain-json-section__title">{label}</h3>
				)}
				<div className="domain-json-section__actions">
					{collapsible ? (
						<Button
							variant="ghost"
							size="xs"
							aria-expanded={expanded}
							onClick={() => setExpanded(!expanded)}
						>
							{expanded ? "Show fewer lines" : `Show all ${lines} lines`}
						</Button>
					) : null}
					{/* As IdChip: a stable name, the icon swap as the visible cue, an always-mounted status. */}
					<Button
						variant="ghost"
						size="xs"
						aria-label={`Copy ${noun}`}
						onClick={() => copy(text)}
					>
						<CopyIcon copied={copied} placement="inline-start" />
						Copy
					</Button>
					<span className="studio-visually-hidden" role="status">
						{copied ? `Copied ${noun}` : ""}
					</span>
				</div>
			</div>
			<pre className="domain-json" data-collapsed={collapsible && !expanded}>
				<JsonCode value={text} />
			</pre>
		</section>
	);
};

export const JsonCard = ({
	title,
	sections,
}: {
	title: string;
	sections: ReadonlyArray<JsonSection>;
}): ReactElement | null => {
	const shown = sections.flatMap((section) => {
		const text = jsonText(section.value);
		return text === null ? [] : [{ label: section.label, text }];
	});
	const [only] = shown;
	if (only === undefined) return null;
	if (shown.length === 1) {
		return (
			<Card className="domain-card">
				<JsonBlock label={only.label} text={only.text} asCardTitle />
			</Card>
		);
	}
	return (
		<Card className="domain-card">
			<h2 className="domain-card__title">{title}</h2>
			{shown.map((section) => (
				<JsonBlock
					key={section.label}
					label={section.label}
					text={section.text}
					asCardTitle={false}
				/>
			))}
		</Card>
	);
};
