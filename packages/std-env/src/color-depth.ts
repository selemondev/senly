// Color-depth detection adapted from Node.js tty internals (MIT):
// https://github.com/nodejs/node/blob/5b32bb1573dace2dd058c05ac4fab1e4e446c775/lib/internal/tty.js#L123
import { env, getEnvVar } from "./env.js";

const COLORS_2 = 1;
const COLORS_16 = 4;
const COLORS_256 = 8;
const COLORS_16m = 24;

const TERM_ENVS: Record<string, number> = {
	eterm: COLORS_16,
	cons25: COLORS_16,
	console: COLORS_16,
	cygwin: COLORS_16,
	dtterm: COLORS_16,
	gnome: COLORS_16,
	hurd: COLORS_16,
	jfbterm: COLORS_16,
	konsole: COLORS_16,
	kterm: COLORS_16,
	mlterm: COLORS_16,
	mosh: COLORS_16m,
	putty: COLORS_16,
	st: COLORS_16,
	// http://lists.schmorp.de/pipermail/rxvt-unicode/2016q2/002261.html
	"rxvt-unicode-24bit": COLORS_16m,
	// https://bugs.launchpad.net/terminator/+bug/1030562
	terminator: COLORS_16m,
	"xterm-kitty": COLORS_16m,
};

const CI_ENVS_MAP = new Map(
	Object.entries({
		APPVEYOR: COLORS_256,
		BUILDKITE: COLORS_256,
		CIRCLECI: COLORS_16m,
		DRONE: COLORS_256,
		GITEA_ACTIONS: COLORS_16m,
		GITHUB_ACTIONS: COLORS_16m,
		GITLAB_CI: COLORS_256,
		TRAVIS: COLORS_256,
	}),
);

const TERM_ENVS_REG_EXP = [
	/ansi/,
	/color/,
	/linux/,
	/direct/,
	/^con[0-9]*x[0-9]/,
	/^rxvt/,
	/^screen/,
	/^xterm/,
	/^vt100/,
	/^vt220/,
];

/** Returns the detected terminal color depth in bits: 1, 4, 8, or 24. */
export const getColorDepth = (): number => {
	const forceColor = getEnvVar("FORCE_COLOR");
	if (forceColor !== undefined) {
		switch (forceColor) {
			case "":
			case "1":
			case "true":
				return COLORS_16;
			case "2":
				return COLORS_256;
			case "3":
				return COLORS_16m;
			default:
				return COLORS_2;
		}
	}

	const nodeDisableColors = getEnvVar("NODE_DISABLE_COLORS");
	const noColor = getEnvVar("NO_COLOR");
	const term = getEnvVar("TERM");
	if (
		(nodeDisableColors !== undefined && nodeDisableColors !== "") ||
		(noColor !== undefined && noColor !== "") ||
		term === "dumb"
	) {
		return COLORS_2;
	}

	if (getEnvVar("TMUX")) return COLORS_16m;

	if ("TF_BUILD" in env && "AGENT_NAME" in env) return COLORS_16;

	if ("CI" in env) {
		for (const [envName, colors] of CI_ENVS_MAP) {
			if (envName in env) return colors;
		}
		return getEnvVar("CI_NAME") === "codeship" ? COLORS_256 : COLORS_2;
	}

	const teamCityVersion = getEnvVar("TEAMCITY_VERSION");
	if (teamCityVersion !== undefined) {
		return /^(9\.(0*[1-9]\d*)\.|\d{2,}\.)/.test(teamCityVersion)
			? COLORS_16
			: COLORS_2;
	}

	const termProgramVersion = getEnvVar("TERM_PROGRAM_VERSION");
	switch (getEnvVar("TERM_PROGRAM")) {
		case "iTerm.app":
			return !termProgramVersion || /^[0-2]\./.test(termProgramVersion)
				? COLORS_256
				: COLORS_16m;
		case "HyperTerm":
		case "MacTerm":
			return COLORS_16m;
		case "Apple_Terminal":
			return COLORS_256;
	}

	const colorTerm = getEnvVar("COLORTERM");
	if (colorTerm === "truecolor" || colorTerm === "24bit") return COLORS_16m;

	if (term) {
		if (/truecolor/.test(term)) return COLORS_16m;
		if (term.startsWith("xterm-256")) return COLORS_256;

		const termEnv = term.toLowerCase();
		const configuredDepth = TERM_ENVS[termEnv];
		if (configuredDepth !== undefined) return configuredDepth;
		if (TERM_ENVS_REG_EXP.some((pattern) => pattern.test(termEnv))) {
			return COLORS_16;
		}
	}

	return colorTerm ? COLORS_16 : COLORS_2;
};
