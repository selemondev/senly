# Contributing to Senly

Senly welcomes bug fixes, new features, and documentation improvements. Read the [Code of Conduct](CODE_OF_CONDUCT.md) before you contribute.

## Report a bug or request a feature

Search [existing issues](https://github.com/selemondev/senly/issues) before you open a new one.

- For a bug, include the package name and version, steps to reproduce it, the expected result, and the actual result.
- For a feature request, describe the problem and the change you want.
- For security reports, follow the [security policy](SECURITY.md).

## Set up the project

1. [Fork Senly](https://github.com/selemondev/senly/fork) and clone your fork.
2. Create a branch from `dev`. Keep each pull request focused on one change.
3. Use Node.js 24 or later and Bun 1.5.0. Install the dependencies from the repository root.

```sh
bun install --frozen-lockfile
```

<details>
<summary>npm, pnpm, or Yarn</summary>

- npm · `npx bun@1.5.0 install --frozen-lockfile`
- pnpm · `pnpm dlx bun@1.5.0 install --frozen-lockfile`
- Yarn · `yarn dlx bun@1.5.0 install --frozen-lockfile`

</details>

## Make your changes

Edit the [packages](packages) or the [documentation](apps/docs/content/docs).

- For a code change, add or update the relevant tests. Run the tests and type checks for the package you changed.
- For a documentation change, preview the page and follow its links.

## Open a pull request

1. Push your branch and [open a pull request](https://github.com/selemondev/senly/compare) against `dev`.
2. Use a [Conventional Commits](https://www.conventionalcommits.org/en/v1.0.0/) title, such as `fix(checkout): keep the selected currency`.
3. Describe what changed, why, and how you tested it. Link any related issue.
