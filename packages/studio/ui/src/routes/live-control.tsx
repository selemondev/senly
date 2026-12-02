import { Button } from "@senly/ui/react/button";
import { Pause, Play } from "lucide-react";
import { AnimatePresence, motion } from "motion/react";
import type { ReactElement } from "react";

import type { StreamState } from "../lib/queries";

import "./domain.css";

const STATE_LABEL = {
	connecting: "Connecting…",
	open: "Live",
	reconnecting: "Reconnecting…",
} as const satisfies Record<StreamState, string>;

const PAUSED = "Paused";
const STATUS_LABELS = [...Object.values(STATE_LABEL), PAUSED];

export const LiveControl = ({
	live,
	state,
	subject,
	onToggle,
}: {
	live: boolean;
	state: StreamState;
	subject: string;
	onToggle: () => void;
}): ReactElement => (
	<span className="domain-live-control">
		<Button variant="outline" onClick={onToggle}>
			<AnimatePresence mode="popLayout" initial={false}>
				<motion.span
					key={live ? "pause" : "play"}
					className="domain-swap-icon"
					data-icon="inline-start"
					initial={{ opacity: 0, scale: 0.25, filter: "blur(4px)" }}
					animate={{ opacity: 1, scale: 1, filter: "blur(0px)" }}
					exit={{ opacity: 0, scale: 0.25, filter: "blur(4px)" }}
					transition={{ type: "spring", duration: 0.3, bounce: 0 }}
				>
					{live ? <Pause aria-hidden="true" /> : <Play aria-hidden="true" />}
				</motion.span>
			</AnimatePresence>
			{live ? `Pause live ${subject}` : `Watch live ${subject}`}
		</Button>
		<span
			className="domain-live domain-live--status"
			data-state={live ? state : undefined}
			role="status"
		>
			<span className="domain-live__dot" aria-hidden="true" />
			<span className="domain-live__label">
				{STATUS_LABELS.map((label) => (
					<span
						key={label}
						aria-hidden={
							label === (live ? STATE_LABEL[state] : PAUSED) ? undefined : true
						}
					>
						{label}
					</span>
				))}
			</span>
		</span>
	</span>
);
