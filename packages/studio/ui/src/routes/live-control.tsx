import { Button } from "@senly/ui/button";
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

/**
 * The live-tail control every live surface shares: a Pause/Play toggle beside
 * one status region holding the dot and the state's word, so a screen reader
 * hears one change per transition.
 */
export const LiveControl = ({
	live,
	state,
	subject,
	onToggle,
}: {
	live: boolean;
	state: StreamState;
	/** What the tail streams, in the button's words: "events", "logs". */
	subject: string;
	onToggle: () => void;
}): ReactElement => (
	<span className="domain-live-control">
		<Button variant="outline" size="sm" onClick={onToggle}>
			<AnimatePresence mode="popLayout" initial={false}>
				<motion.span
					key={live ? "pause" : "play"}
					className="domain-copy-icon"
					data-icon="inline-start"
					initial={{ opacity: 0, scale: 0.25, filter: "blur(4px)" }}
					animate={{ opacity: 1, scale: 1, filter: "blur(0px)" }}
					exit={{ opacity: 0, scale: 0.25, filter: "blur(4px)" }}
					transition={{ type: "spring", duration: 0.3, bounce: 0 }}
				>
					{live ? (
						<Pause size={14} aria-hidden="true" />
					) : (
						<Play size={14} aria-hidden="true" />
					)}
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
			{live ? STATE_LABEL[state] : "Paused"}
		</span>
	</span>
);
