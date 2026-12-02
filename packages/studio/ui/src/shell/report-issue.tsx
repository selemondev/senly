import { Button } from "@senly/ui/react/button";
import { Dialog, DialogContent, DialogTitle } from "@senly/ui/react/dialog";
import { Field, FieldError, FieldLabel } from "@senly/ui/react/field";
import { Input } from "@senly/ui/react/input";
import { Textarea } from "@senly/ui/react/textarea";
import { toast } from "@senly/ui/react/toast";
import type { ReactElement, RefObject } from "react";
import { useState } from "react";

import { useFieldErrors } from "../components/use-field-errors";
import type { Handshake } from "../lib/connector";

const TITLE_REQUIRED = "Add a title to open the draft.";
const REPO = "https://github.com/selemondev/senly";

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
	finalFocus: RefObject<HTMLElement | null>;
}): ReactElement => {
	const [title, setTitle] = useState("");
	const [description, setDescription] = useState("");
	const [titleError, setTitleError] = useFieldErrors(
		title,
		(next): string | undefined =>
			next.trim().length === 0 ? TITLE_REQUIRED : undefined,
		undefined,
	);
	const [blockedUrl, setBlockedUrl] = useState<string | null>(null);

	const report = diagnostics(handshake, target);

	const finish = () => {
		onOpenChange(false);
		setTitle("");
		setDescription("");
		setBlockedUrl(null);
		toast.success({ title: "Issue draft opened on GitHub" });
	};

	const submit = () => {
		if (title.trim().length === 0) {
			setTitleError(TITLE_REQUIRED);
			return;
		}
		setTitleError(undefined);
		const body = `${description.trim()}\n\n---\n\n**Diagnostics**\n\n${report}\n`;
		const url = issueUrl(title.trim(), body);
		const draft = window.open(url, "_blank");
		if (draft === null) {
			setBlockedUrl(url);
			return;
		}
		draft.opener = null;
		finish();
	};

	return (
		<Dialog open={open} onOpenChange={onOpenChange}>
			<DialogContent className="studio-report" finalFocus={finalFocus}>
				<DialogTitle>Report an issue</DialogTitle>

				<Field
					className="studio-report__field"
					invalid={titleError !== undefined}
				>
					<FieldLabel htmlFor="report-title">Title</FieldLabel>
					<Input
						id="report-title"
						value={title}
						autoFocus
						placeholder="Search returns no rows"
						aria-invalid={titleError === undefined ? undefined : true}
						aria-describedby={
							titleError === undefined ? undefined : "report-title-error"
						}
						onChange={(event) => {
							setTitle(event.target.value);
							setBlockedUrl(null);
						}}
						onKeyDown={(event) => {
							if (event.key === "Enter") submit();
						}}
					/>
					{titleError === undefined ? null : (
						<FieldError id="report-title-error" match>
							{titleError}
						</FieldError>
					)}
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
						onChange={(event) => {
							setDescription(event.target.value);
							setBlockedUrl(null);
						}}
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
					<span className="studio-report__note" role="status">
						{blockedUrl === null ? (
							"Opens a draft on GitHub."
						) : (
							<>
								The browser blocked the new tab.{" "}
								<a
									href={blockedUrl}
									target="_blank"
									rel="noopener noreferrer"
									onClick={finish}
								>
									Open the draft
								</a>
							</>
						)}
					</span>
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
