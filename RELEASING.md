# Releasing

Senly packages reach npm only through `.github/workflows/release.yml`. Nobody publishes from a laptop, and CI holds no npm token.

## Release a package

1. Set the new `version` in the package's `package.json` and merge it into `dev` or `main`.
2. Tag that commit as `@senly/<package>@<version>` and push the tag:

   ```sh
   git tag @senly/core@1.2.0 <commit>
   git push origin @senly/core@1.2.0
   ```

The workflow stops before publishing when:

- the tag does not match the package's name and `version`;
- the tagged commit is on neither `dev` nor `main`;
- a `@senly/*` package defines `preinstall`, `install` or `postinstall`, or lacks its `repository` or `files` field;
- a breaking commit since the package's last tag has no guide in `packages/cli/upgrades/<version>.md`;
- the tarball holds test fixtures or files that look like secrets;
- the package depends on a `@senly/*` version that is not on npm.

It installs with `--frozen-lockfile --ignore-scripts`, builds, packs, and publishes the tarball with `npm publish --provenance --access public`. npm signs in through trusted publishing (OIDC), so the publish job needs only `id-token: write`.

A version with a prerelease part, such as `1.2.0-beta.1`, goes to the `next` dist-tag. Every other version goes to `latest`.

Release a package only after every `@senly/*` package it depends on is on npm at the version it names. For example, `@senly/errors` needs `@senly/shared` and `@senly/std-env` first.

## One-time npm setup

The repository owner does this once, on npmjs.com and GitHub.

1. Turn on two-factor authentication for every npm account that maintains a `@senly/*` package, and in the `senly` organization settings require it for all members.
2. Make the GitHub repository public. npm does not create provenance for a private repository.
3. Make sure each package exists on npm. npm only lets you add a trusted publisher to a package that is already published. For a new package, publish a placeholder by hand with 2FA: a folder holding only a README and a `package.json` with the package name, version `0.0.0-placeholder` and the `repository` field, then `npm publish --access public --tag placeholder`. Then run `npm deprecate @senly/<package>@0.0.0-placeholder "Placeholder; install a released version"`. The prerelease version never matches a real dependency range.
4. On each package's page, open **Settings → Trusted publishing** and add a GitHub Actions publisher:
   - Organization or user: `selemondev`
   - Repository: `senly`
   - Workflow filename: `release.yml`
   - Environment name: `npm`
   - Allowed actions: tick **npm publish**

   With npm 11.15.0 or later, the same step from a terminal is `npm trust github @senly/<package> --file release.yml --repo selemondev/senly --env npm --allow-publish`.

5. Push the package's first release tag within 2 days of step 4. A trusted publisher that has not published within 2 days expires; delete it and add it again.
6. After that first publish, open **Settings → Publishing access** on each package, choose **Require two-factor authentication and disallow tokens**, and revoke any npm automation tokens.

On GitHub, add a deployment rule to the `npm` environment so it accepts only `@senly/*@*` tags, and a tag ruleset so only maintainers can push those tags.

Sources: [Trusted publishing for npm packages](https://docs.npmjs.com/trusted-publishers), [Generating provenance statements](https://docs.npmjs.com/generating-provenance-statements), [npm trust](https://docs.npmjs.com/cli/v11/commands/npm-trust).
