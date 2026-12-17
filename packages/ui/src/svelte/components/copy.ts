import { writeClipboard } from "../../lib/clipboard.js";
import { showToast } from "./toast-store.svelte.js";

export interface CopyRequest {
	text: string;
	subject: string;
}

export type Copy = (request: CopyRequest) => void;

export const COPIED_MS = 1600;

const CLIPBOARD_FIX = "Allow clipboard access for this site, then try again.";

let slots = 0;

export function toastSlot(): string {
	slots += 1;
	return `senly-copy-${slots}`;
}

export function showCopyFailed(subject: string, slot: string): void {
	showToast(
		"error",
		{ title: `Couldn't copy ${subject}`, description: CLIPBOARD_FIX },
		slot,
	);
}

export function useCopy(): Copy {
	const slot = toastSlot();
	return ({ text, subject }) => {
		void writeClipboard(text).then((ok) => {
			if (ok) showToast("success", { title: `Copied ${subject}` }, slot);
			else showCopyFailed(subject, slot);
		});
	};
}
