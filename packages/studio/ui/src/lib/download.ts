/**
 * The anchor-click download is lifted from data-peek's `downloadFile` —
 * `apps/desktop/src/renderer/src/lib/export.ts`, MIT,
 * Copyright (c) 2024 Rohith Gilla.
 */
export const download = (
	text: string,
	filename: string,
	mimeType: string,
): void => {
	const url = URL.createObjectURL(new Blob([text], { type: mimeType }));
	const link = document.createElement("a");
	link.href = url;
	link.download = filename;
	document.body.append(link);
	link.click();
	link.remove();
	URL.revokeObjectURL(url);
};
