"use client";

import { Button } from "@senly/ui/react/button";
import { Textarea } from "@senly/ui/react/textarea";
import { Check, Copy, X } from "lucide-react";
import { useRef } from "react";
import claude from "simple-icons/icons/claude.svg?url";
import cursor from "simple-icons/icons/cursor.svg?url";
import copilot from "simple-icons/icons/githubcopilot.svg?url";

import { billingPrompt, billingRequest } from "./billing-prompt";
import { useCopyState } from "./kit/use-copy-state";

import "./agent-prompt.css";

export function AgentPrompt() {
	const [state, copy, dismiss] = useCopyState({ persistFailure: true });
	const button = useRef<HTMLButtonElement>(null);
	const copied = state === "copied";

	return (
		<div className="agent-prompt-frame">
			<div className="agent-prompt">
				<div className="agent-prompt__marks" aria-hidden="true">
					{[claude, copilot, cursor].map((mark) => (
						<span key={mark}>
							<span style={{ maskImage: `url("${mark}")` }} />
						</span>
					))}
				</div>
				<span className="agent-prompt__sentence text-sm">{billingRequest}</span>
				<Button ref={button} size="lg" onClick={() => copy(billingPrompt())}>
					<span className="agent-prompt__swap">
						<span
							className="inline-flex items-center gap-1.5"
							aria-hidden={copied}
						>
							<Copy aria-hidden="true" data-icon="inline-start" /> Copy prompt
						</span>
						<span
							className="inline-flex items-center gap-1.5"
							aria-hidden={!copied}
						>
							<Check aria-hidden="true" data-icon="inline-start" /> Copied
						</span>
					</span>
				</Button>
				<span role="status" className="sr-only">
					{copied
						? "Copied"
						: state === "failed"
							? "Select and copy the prompt below."
							: ""}
				</span>
				{state === "failed" && (
					<div className="col-span-full grid min-w-0 gap-2 text-left">
						<div className="flex items-center justify-between gap-2">
							<span>Select and copy the prompt below.</span>
							<Button
								size="icon-sm"
								variant="ghost"
								aria-label="Dismiss prompt"
								onClick={() => {
									dismiss();
									button.current?.focus();
								}}
							>
								<X aria-hidden="true" />
							</Button>
						</div>
						<Textarea
							aria-label="Billing prompt"
							readOnly
							rows={5}
							value={billingPrompt()}
							onFocus={(event) => event.currentTarget.select()}
						/>
					</div>
				)}
			</div>
		</div>
	);
}
