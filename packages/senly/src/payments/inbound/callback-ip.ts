const MAPPED_DOTTED = /^::ffff:(\d{1,3}(?:\.\d{1,3}){3})$/i;

export const isAllowedIp = (
	allowed: readonly string[],
	ip: string | null,
): boolean => {
	if (!ip) return false;
	const trimmed = ip.trim();
	const dotted = MAPPED_DOTTED.exec(trimmed);
	return allowed.includes(dotted?.[1] ?? trimmed);
};
