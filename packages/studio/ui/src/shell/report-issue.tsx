import { Button } from "@senly/ui/button";
import { Dialog, DialogContent, DialogTitle } from "@senly/ui/dialog";
import { Field, FieldError, FieldLabel } from "@senly/ui/field";
import { Input } from "@senly/ui/input";
import { Textarea } from "@senly/ui/textarea";
import { toast } from "@senly/ui/toast";
import type { ReactElement, RefObject } from "react";
import { useState } from "react";

import type { Handshake } from "../lib/connector";

const REPO = "https://github.com/selemondev/senly";

/**
 * Studio has no endpoint to post to, so a report opens as a pre-filled
 * GitHub issue. A fake submit that dropped reports would be worse, and the
 * button says where it goes.
 *
 * The diagnostics ride along so nobody is asked for their connector
 * version, and the reporter sees the block before it leaves.
 */
const diagnostics = (handshake: Handshake, target: string): string =>
	[
		`- Environment: ${handshake.environment}${handshake.readOnly ? " (read-only)" : ""}`,
		`- Connector: ${handshake.connectorVersion} at ${target}`,
		`- Protocol: ${handshake.protocolVersion}`,
		`- API version: ${handshake.apiVersion}`,
		`- Page: ${window.location.pathname}`,
		`- Browser: ${navigator.userAgent}`,
	].join("\n");

const issueUrl = (title: string, body: string): string => {
	const url = new URL(`${REPO}/issues/new`);
	url.searchParams.set("title", title);
	url.searchParams.set("body", body);
	url.searchParams.set("labels", "studio");
	return url.toString();
};

export const ReportIssueDialog = ({
	open,
	onOpenChange,
	handshake,
	target,
	finalFocus,
}: {
	open: boolean;
	onOpenChange: (next: boolean) => void;
	handshake: Handshake;
	target: string;
	/** Where focus lands on close: the row that opened it is gone by then. */
	finalFocus: RefObject<HTMLElement | null>;
}): ReactElement => {
	const [title, setTitle] = useState("");
	const [description, setDescription] = useState("");
	// Raised by a submit without a title, cleared by typing one: the button
	// stays live so pressing it says what is missing instead of doing nothing.
	const [titleMissing, setTitleMissing] = useState(false);

	const report = diagnostics(handshake, target);

	const submit = () => {
		// The title is the one field a maintainer cannot reconstruct, so it is
		// the only one a draft needs.
		if (title.trim().length === 0) {
			setTitleMissing(true);
			return;
		}
		const body = `${description.trim()}\n\n---\n\n**Diagnostics**\n\n${report}\n`;
		window.open(issueUrl(title.trim(), body), "_blank", "noopener");
		onOpenChange(false);
		setTitle("");
		setDescription("");
		toast({ title: "Issue draft opened on GitHub" });
	};

	return (
		<Dialog open={open} onOpenChange={onOpenChange}>
			<DialogContent className="studio-report" finalFocus={finalFocus}>
				<DialogTitle>Report an issue</DialogTitle>

				<Field className="studio-report__field" invalid={titleMissing}>
					<FieldLabel htmlFor="report-title">Title</FieldLabel>
					<Input
						id="report-title"
						value={title}
						autoFocus
						placeholder="Search returns no rows"
						aria-invalid={titleMissing || undefined}
						aria-describedby={titleMissing ? "report-title-error" : undefined}
						onChange={(event) => {
							setTitle(event.target.value);
							if (event.target.value.trim().length > 0) setTitleMissing(false);
						}}
						// Enter submits from a single-line field, the way every
						// other one-line form on the web behaves.
						onKeyDown={(event) => {
							if (event.key === "Enter") submit();
						}}
					/>
					{titleMissing ? (
						<FieldError id="report-title-error" match>
							Add a title to open the draft.
						</FieldError>
					) : null}
				</Field>

				<Field className="studio-report__field">
					<FieldLabel htmlFor="report-description">What happened?</FieldLabel>
					<Textarea
						id="report-description"
						value={description}
						rows={6}
						placeholder={
							"What you did\nWhat you expected\nWhat happened instead"
						}
						onChange={(event) => setDescription(event.target.value)}
						onKeyDown={(event) => {
							if (event.key === "Enter" && (event.metaKey || event.ctrlKey)) {
								submit();
							}
						}}
					/>
				</Field>

				<details className="studio-report__diagnostics">
					<summary>Diagnostics</summary>
					<pre translate="no">{report}</pre>
				</details>

				<footer className="studio-report__actions">
					<span className="studio-report__note">Opens a draft on GitHub.</span>
					<span className="studio-report__buttons">
						<Button
							variant="outline"
							size="sm"
							onClick={() => onOpenChange(false)}
						>
							Cancel
						</Button>
						<Button size="sm" onClick={submit}>
							Open on GitHub
						</Button>
					</span>
				</footer>
			</DialogContent>
		</Dialog>
	);
};
