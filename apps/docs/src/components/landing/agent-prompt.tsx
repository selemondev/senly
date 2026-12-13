"use client";

import { Button } from "@senly/ui/react/button";
import {
	Dialog,
	DialogContent,
	DialogDescription,
	DialogFooter,
	DialogHeader,
	DialogTitle,
	DialogTrigger,
} from "@senly/ui/react/dialog";
import { Textarea } from "@senly/ui/react/textarea";
import { Check, Copy, Maximize2 } from "lucide-react";
import { useState } from "react";
import claude from "simple-icons/icons/claude.svg?url";
import cursor from "simple-icons/icons/cursor.svg?url";
import copilot from "simple-icons/icons/githubcopilot.svg?url";
import mcp from "simple-icons/icons/modelcontextprotocol.svg?url";

import { billingPrompt, billingRequest, billingSteps } from "./billing-prompt";
import { useCopyState } from "./kit/use-copy-state";

import "./agent-prompt.css";

function PromptPreview() {
	return (
		<div
			className="agent-prompt__preview"
			tabIndex={0}
			role="region"
			aria-label="Setup instructions"
		>
			{billingSteps().map(({ title, lines }, index) => (
				<section key={title}>
					<h3>
						{index + 1}. {title}
					</h3>
					{lines.map((line) => (
						<p key={line}>{line}</p>
					))}
				</section>
			))}
		</div>
	);
}

export function AgentPrompt() {
	const [preview, setPreview] = useState(false);
	const [state, copy, dismiss] = useCopyState({ persistFailure: true });
	const copied = state === "copied";
	const failed = state === "failed";
	const copyButton = (
		<div className="agent-prompt__action" data-copied={copied}>
			<Button size="lg" onClick={() => copy(billingPrompt())}>
				<span className="agent-prompt__swap">
					<span aria-hidden={copied}>
						<Copy aria-hidden="true" /> Copy prompt
					</span>
					<span className="agent-prompt__success" aria-hidden={!copied}>
						<Check className="size-6" strokeWidth={2.5} aria-hidden="true" />
						<span className="sr-only">Copied</span>
					</span>
				</span>
			</Button>
		</div>
	);

	return (
		<Dialog
			open={preview || failed}
			onOpenChange={(open) => {
				setPreview(open);
				if (!open) dismiss();
			}}
		>
			<div className="agent-prompt-frame">
				<div className="agent-prompt">
					<div className="agent-prompt__marks" aria-hidden="true">
						{[claude, copilot, cursor].map((mark) => (
							<span key={mark}>
								<span style={{ maskImage: `url("${mark}")` }} />
							</span>
						))}
						<span>
							<img src="/logos/antigravity.svg" width={24} height={24} alt="" />
						</span>
					</div>
					<div className="agent-prompt__request">
						<span className="agent-prompt__sentence">{billingRequest}</span>
						<DialogTrigger render={<Button variant="ghost" size="xs" />}>
							<span
								className="agent-prompt__mcp"
								aria-hidden="true"
								style={{ maskImage: `url("${mcp}")` }}
							/>
							Preview MCP + CLI setup
							<Maximize2 aria-hidden="true" />
						</DialogTrigger>
					</div>
					{copyButton}
				</div>
				<span role="status" className="sr-only">
					{copied && !preview ? "Copied" : ""}
				</span>
			</div>
			<DialogContent className="agent-prompt__dialog">
				<DialogHeader>
					<DialogTitle className="me-6">{billingRequest}</DialogTitle>
					<DialogDescription>
						{failed
							? "Clipboard access failed. Select and copy the prompt below."
							: "Copy these instructions into your coding agent."}
					</DialogDescription>
				</DialogHeader>
				{failed ? (
					<Textarea
						aria-label="Billing prompt"
						readOnly
						rows={10}
						spellCheck={false}
						value={billingPrompt()}
						onFocus={(event) => event.currentTarget.select()}
					/>
				) : (
					<PromptPreview />
				)}
				<DialogFooter>
					<span role="status" className="sr-only">
						{copied ? "Copied" : ""}
					</span>
					{copyButton}
				</DialogFooter>
			</DialogContent>
		</Dialog>
	);
}
