import { useId } from "vue";

import { writeClipboard } from "../../lib/clipboard";
import { showToast } from "./toast-store";

export interface CopyRequest {
	text: string;
	subject: string;
}

export type Copy = (request: CopyRequest) => void;

const CLIPBOARD_FIX = "Allow clipboard access for this site, then try again.";

export function showCopyFailed(subject: string, slot: string): void {
	showToast(
		"error",
		{ title: `Couldn't copy ${subject}`, description: CLIPBOARD_FIX },
		slot,
	);
}

export function useToastSlot(): string {
	return `senly-copy-${useId()}`;
}

export function useCopy(): Copy {
	const slot = useToastSlot();
	return ({ text, subject }) => {
		void writeClipboard(text).then((ok) => {
			if (ok) showToast("success", { title: `Copied ${subject}` }, slot);
			else showCopyFailed(subject, slot);
		});
	};
}
