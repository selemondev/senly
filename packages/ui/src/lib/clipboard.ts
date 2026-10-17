export async function writeClipboard(text: string): Promise<boolean> {
	try {
		await navigator.clipboard.writeText(text);
		return true;
	} catch {}
	const holder = document.createElement("textarea");
	holder.value = text;
	holder.readOnly = true;
	holder.style.position = "fixed";
	holder.style.top = "0";
	holder.style.opacity = "0";
	document.body.append(holder);
	holder.select();
	let copied = false;
	try {
		copied = document.execCommand("copy");
	} catch {
		copied = false;
	}
	holder.remove();
	return copied;
}
