# Development

Use Bun for all workspace and documentation commands.

## Requirements

Install these tools before you work in the repository:

- Node.js 24 or newer
- Bun 1.3.14
- Git

::: tip Pinned package manager
The repository pins Bun 1.3.14 in the root `package.json` `devEngines` field. Update Bun before you install dependencies.
:::

## Install the workspace

1. Clone the repository.

   ```bash
   git clone https://github.com/selemondev/senly.git
   ```

2. Enter the repository directory.

   ```bash
   cd senly
   ```

3. Install the workspace dependencies.

   ```bash
   bun install
   ```

## Run the documentation site

Start the VitePress development server from the repository root.

```bash
bun run docs
```

VitePress prints the local URL in the terminal. The server updates the page after each saved change.

## Edit documentation

Add Markdown pages under `docs/`. VitePress maps each Markdown path to the same URL path.

Edit navigation and site configuration in `docs/.vitepress/config.mts`.

Edit design tokens in `docs/.vitepress/theme/tokens.css`. Add component styles to `docs/.vitepress/theme/styles.css`.

## Validate changes

Run the documentation checks before you commit a change.

```bash
bun run docs:check
```

This command checks the documentation files and builds the static site.

When you diagnose a VitePress build error, build the site without the file check.

```bash
bun run docs:build
```

After a successful build, preview the production site.

```bash
bun --filter docs preview
```
