import { Button } from "@senly/ui/button";
import { Dialog, DialogContent, DialogTitle } from "@senly/ui/dialog";
import { Field, FieldDescription, FieldLabel } from "@senly/ui/field";
import { Input } from "@senly/ui/input";
import { Textarea } from "@senly/ui/textarea";
import { toast } from "@senly/ui/toast";
import type { ReactElement } from "react";
import { useState } from "react";

import type { Handshake } from "../lib/connector";

const REPO = "https://github.com/selemondev/senly";

/**
 * The report is composed here and opened as a pre-filled GitHub issue —
 * Studio has no endpoint of its own to post to, and inventing one that
 * silently dropped reports would be worse than handing the user a draft
 * they can see and edit. The button says where it goes for the same reason.
 *
 * Every report carries the diagnostics a maintainer asks for first, so the
 * reporter is never asked to go and find their connector version. They are
 * shown the block before it is sent: nothing leaves the machine unseen.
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
}: {
	open: boolean;
	onOpenChange: (next: boolean) => void;
	handshake: Handshake;
	target: string;
}): ReactElement => {
	const [title, setTitle] = useState("");
	const [description, setDescription] = useState("");

	const report = diagnostics(handshake, target);
	// The title is the one field a maintainer cannot reconstruct, so it is
	// the only one that gates the button.
	const ready = title.trim().length > 0;

	const submit = () => {
		if (!ready) return;
		const body = `${description.trim()}\n\n---\n\n**Diagnostics**\n\n${report}\n`;
		window.open(issueUrl(title.trim(), body), "_blank", "noopener");
		onOpenChange(false);
		setTitle("");
		setDescription("");
		toast({ title: "Issue draft opened on GitHub" });
	};

	return (
		<Dialog open={open} onOpenChange={onOpenChange}>
			<DialogContent className="studio-report">
				<DialogTitle className="studio-report__title">
					Report an issue
				</DialogTitle>

				<Field className="studio-report__field">
					<FieldLabel htmlFor="report-title">Title</FieldLabel>
					<Input
						id="report-title"
						value={title}
						autoFocus
						placeholder="Customers list is empty after filtering"
						onChange={(event) => setTitle(event.target.value)}
						// Enter submits from a single-line field, the way every
						// other one-line form on the web behaves.
						onKeyDown={(event) => {
							if (event.key === "Enter") submit();
						}}
					/>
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
					<FieldDescription>
						Optional, but the three lines above are what get a bug fixed.
					</FieldDescription>
				</Field>

				<details className="studio-report__diagnostics">
					<summary>Diagnostics attached to this report</summary>
					<pre>{report}</pre>
				</details>

				<footer className="studio-report__actions">
					<span className="studio-report__note">
						Opens a pre-filled issue on GitHub. Nothing is sent from Studio.
					</span>
					<span className="studio-report__buttons">
						<Button
							variant="outline"
							size="sm"
							onClick={() => onOpenChange(false)}
						>
							Cancel
						</Button>
						<Button size="sm" disabled={!ready} onClick={submit}>
							Open on GitHub
						</Button>
					</span>
				</footer>
			</DialogContent>
		</Dialog>
	);
};
