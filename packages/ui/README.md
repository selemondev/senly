# @senly/ui

`@senly/ui` provides accessible React components with automatic, scoped styles for Senly applications.

The package uses shadcn component structures and Base UI primitives. Engineers import one component without importing a global stylesheet.

## Style delivery

Each component entry imports its own static CSS. The application bundler includes that CSS when it includes the component.

Component subpaths keep the package tree-shakeable. An application that does not import a component does not receive that component CSS.

The styles have these properties:

- No runtime style injector
- No global reset or body styles
- Namespaced `senly-*` selectors
- Zero-specificity defaults through `:where()`
- CSS custom properties for theme overrides
- Component-level CSS files instead of one package stylesheet

## Server rendering

Component entries import `.css` files, which plain Node cannot load. Server rendering needs a bundler or runtime that handles CSS imports, such as Bun or Vite.

Vite SSR loads packages from `node_modules` through Node. Listing the package keeps it in the Vite build:

```ts title="vite.config.ts"
export default defineConfig({
	ssr: { noExternal: ["@senly/ui"] },
});
```

## Install

Install the package and its React peer dependency:

```sh
bun add @senly/ui react
```

The package requires React 18.2 or a later version.

## Use

Import each component from its subpath:

```tsx
import type { ButtonProps } from "@senly/ui/button";
import { Button } from "@senly/ui/button";

const saveButtonProps: ButtonProps = {
	variant: "default",
};

export function SaveAction() {
	return <Button {...saveButtonProps}>Save</Button>;
}
```

No stylesheet import is necessary.

## Override the theme

Set Senly custom properties on any ancestor. The values apply only to Senly components inside that ancestor.

```css
.checkout {
	--senly-color-primary: #0f766e;
	--senly-color-primary-border: #115e59;
	--senly-color-primary-hover: #0d5f59;
	--senly-color-primary-foreground: #ffffff;
	--senly-radius-control: 0.75rem;
}
```

The brand accent is `#FF5800`; primary fills use `#D14800`, the lightest step of the brand hue where white text meets WCAG AA 4.5:1, in both themes (hover goes one step deeper to `#BC4100`). Importing `@senly/ui/tokens.css` also loads Inter Variable (via `@fontsource-variable/inter`).

## Override one component

Pass a class through `className`:

```tsx
<Button className="checkout-button">Pay now</Button>
```

```css
.checkout-button {
	min-height: 2.75rem;
	--senly-button-padding-inline: 1.25rem;
}
```

Senly selectors have zero specificity. A consumer class overrides them without `!important`.

## Dark theme

Add `dark` or `data-senly-theme="dark"` to an ancestor:

```tsx
<section data-senly-theme="dark">
	<Button>Continue</Button>
</section>
```

Custom properties still take precedence over the dark fallback values.

## Button

`Button` uses the accessible Base UI button primitive. It uses `type="button"` by default to prevent an unintended form submission.

Available variants are `default`, `secondary`, `outline`, `ghost`, `destructive`, and `link`.

Available sizes are `xs`, `sm`, `default`, `lg`, `icon-xs`, `icon-sm`, `icon`, and `icon-lg`.

Pass `type="submit"` when the button submits a form. Native button properties, events, disabled state, children, and refs pass to the primitive.

Icons inside a button size to it: 12px at `xs`, 14px at `sm`, 16px otherwise. When a button has an icon and a label, mark the icon with the side it sits on, `data-icon="inline-start"` or `data-icon="inline-end"`. That side gets 2px less padding, so the pair looks centred instead of the icon looking pushed away from the edge:

```tsx
<Button>
	<Plus aria-hidden="true" data-icon="inline-start" />
	New project
</Button>
```

To change a button's padding, set `--senly-button-padding-inline` rather than `padding-inline`, so a marked icon side follows it.

## Add a shadcn component

Run this command from the repository root:

```sh
bunx shadcn add dialog --cwd packages/ui
```

Keep the generated primitive and behavior. Move its visual rules into a namespaced, co-located CSS file.

Add a component subpath that imports the CSS. Do not add the component to the package root barrel.

## Development

Run these commands from the repository root:

```sh
bun --filter @senly/ui check
bun --filter @senly/ui build
bun --filter @senly/ui pack:dry-run
```

The build creates separate ESM and CSS files for each public component entry.
