export interface Version {
	major: number;
	minor: number;
	patch: number;
	prerelease: string[];
}

const PATTERN =
	/^v?(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?(?:\+[0-9A-Za-z.-]+)?$/;

export const parseVersion = (text: string): Version | null => {
	const match = PATTERN.exec(text.trim());
	if (match === null) return null;
	return {
		major: Number(match[1]),
		minor: Number(match[2]),
		patch: Number(match[3]),
		prerelease: match[4] === undefined ? [] : match[4].split("."),
	};
};

const compareIdentifier = (a: string, b: string): number => {
	const numeric = /^\d+$/;
	const aNumber = numeric.test(a);
	const bNumber = numeric.test(b);
	if (aNumber && bNumber) return Math.sign(Number(a) - Number(b));
	if (aNumber) return -1;
	if (bNumber) return 1;
	return a < b ? -1 : a > b ? 1 : 0;
};

export const compareVersions = (a: Version, b: Version): number => {
	const core =
		Math.sign(a.major - b.major) ||
		Math.sign(a.minor - b.minor) ||
		Math.sign(a.patch - b.patch);
	if (core !== 0) return core;
	if (a.prerelease.length === 0 || b.prerelease.length === 0) {
		return Math.sign(b.prerelease.length - a.prerelease.length);
	}
	const length = Math.max(a.prerelease.length, b.prerelease.length);
	for (let i = 0; i < length; i++) {
		const left = a.prerelease[i];
		const right = b.prerelease[i];
		if (left === undefined) return -1;
		if (right === undefined) return 1;
		const order = compareIdentifier(left, right);
		if (order !== 0) return order;
	}
	return 0;
};
