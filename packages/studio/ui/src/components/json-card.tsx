import { Button } from "@senly/ui/button";
import { Card } from "@senly/ui/card";
import { CopyButton } from "@senly/ui/copy-button";
import { useState } from "react";
import type { ReactElement } from "react";

import { jsonCollapses, jsonLineCount, jsonText } from "../lib/detail-copy";
import { JsonCode } from "./json-code";

export type JsonSection = { label: string; value: unknown };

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
	const lines = jsonLineCount(text);
	const collapsible = jsonCollapses(lines);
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
					<CopyButton value={text} subject={noun} aria-label={`Copy ${noun}`}>
						Copy
					</CopyButton>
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
