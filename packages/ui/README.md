<p align="center">
  <a href="https://beta.senly.dev"><img src="https://beta.senly.dev/logo-mark.svg" alt="Senly" width="88" /></a>
</p>

<h1 align="center">Senly UI</h1>

<p align="center">
  Render billing interface components for React, Vue, and Svelte apps.
</p>

<p align="center">
  <a href="https://beta.senly.dev/docs/ui/installation"><strong>Documentation</strong></a>
  ·
  <a href="https://github.com/selemondev/senly/tree/dev/packages/ui"><strong>Source</strong></a>
  ·
  <a href="https://github.com/selemondev/senly/issues/new"><strong>Report a bug</strong></a>
</p>

`@senlys/ui`

## Quick start

| Package manager | Install                       |
| --------------- | ----------------------------- |
| `npm`           | `npm install @senlys/ui@next` |
| `pnpm`          | `pnpm add @senlys/ui@next`    |
| `Yarn`          | `yarn add @senlys/ui@next`    |
| `Bun`           | `bun add @senlys/ui@next`     |

## Render a save button

Import the React button from `@senlys/ui/react/button` to render a Save action.

```tsx
import { Button } from "@senlys/ui/react/button";

export function SaveButton() {
	return <Button type="submit">Save</Button>;
}
```

Each component loads scoped styles automatically with no separate stylesheet import. Import only the entry point matching the active framework.

When using Vite server-side rendering, add `@senlys/ui` to `ssr.noExternal` so Vite processes component stylesheets during server builds.

## Framework entry points

| Import                     | Framework |
| -------------------------- | --------- |
| `@senlys/ui/react/button`  | React     |
| `@senlys/ui/vue/button`    | Vue       |
| `@senlys/ui/svelte/button` | Svelte    |

## Theme overrides

```css
.billing-form {
	--senly-radius-control: 0.75rem;
	--senly-color-primary: #0f766e;
	--senly-color-primary-foreground: #ffffff;
}
```

## Documentation

- [Theming](https://beta.senly.dev/docs/ui/theming)
- [Stylesheets](https://beta.senly.dev/docs/ui/styles)
- [Server rendering](https://beta.senly.dev/docs/ui/server-rendering)

## License

[MIT](https://github.com/selemondev/senly/blob/dev/packages/ui/LICENSE)
