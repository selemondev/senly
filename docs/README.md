# Senly Documentation

This TanStack Start application publishes engineering documentation for the Senly monorepo.

It uses Fumadocs UI, Fumadocs MDX, Tailwind CSS 4, and local full-text search. The content lives in `content/docs/`.

## Why it exists

Engineers need one place for current architecture, package contracts, development commands, and design decisions.

The source code and tests remain authoritative. Update the affected page when a code change makes the documentation incorrect.

## Getting started

Install dependencies from the repository root:

```sh
bun install
```

Start the application:

```sh
bun run docs
```

Open `http://localhost:3000`. The documentation index is at `http://localhost:3000/docs`.

## Content

Add MDX pages under `content/docs/`. Add each page slug to `content/docs/meta.json` to control the sidebar order.

The application exposes local search, page-level Markdown, `/llms.txt`, and `/llms-full.txt`.

Read [Writing documentation](./content/docs/documentation.mdx) for the authoring workflow.

## Development

Run these commands from the repository root:

```sh
bun run docs:check
bun run docs:build
bun run format:md
```

Start the production server after the build is complete:

```sh
bun run docs:start
```

The production build writes the Nitro application to `.output/`.

TanStack Router generates `src/routeTree.gen.ts`. Do not edit that file.

## Design decisions

- TanStack Start supplies typed routes and server handlers.
- Fumadocs MDX keeps documentation versioned with the code.
- Fumadocs UI supplies the documentation layouts and interface components. The shared tokens in `src/styles/app.css` style the landing page and documentation pages.
- Local full-text search avoids a hosted search dependency.
- Nitro keeps the server build independent of one hosting provider.
