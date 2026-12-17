import type { ChangelogConfig } from "changelogen";

const config: Partial<ChangelogConfig> = {
	repo: {
		provider: "github",
		domain: "github.com",
		repo: "selemondev/senly",
	},
	output: "CHANGELOG.md",
	types: {
		feat: { title: "Features", semver: "minor" },
		fix: { title: "Fixes", semver: "patch" },
		perf: { title: "Performance", semver: "patch" },
		refactor: { title: "Refactors", semver: "patch" },
		docs: { title: "Documentation", semver: "patch" },
		build: { title: "Build", semver: "patch" },
		types: { title: "Types", semver: "patch" },
		chore: false,
		examples: false,
		test: false,
		style: false,
		ci: false,
	},
	templates: {
		commitMessage: "chore(release): v{{newVersion}}",
		tagMessage: "v{{newVersion}}",
		tagBody: "v{{newVersion}}",
	},
	publish: {
		private: true,
	},
};

export default config;
