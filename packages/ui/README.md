# @senly/ui

`@senly/ui` provides accessible React components and shared visual tokens for Senly applications.

The package uses shadcn `base-nova` components and Base UI primitives. Engineers import components from one stable package instead of rebuilding common controls.

## Design system

The visual system adapts these functional traits from Clerk:

- Warm neutral page surfaces with white cards
- Compact controls with a 24px to 36px height scale
- A 6px control radius and an 8px card radius
- Hairline borders, restrained shadows, and 150ms control transitions
- Strong text hierarchy with dense labels and readable body text

Senly uses `#FF5800` as its primary brand color. Primary controls use `#141312` text because white text does not meet WCAG AA contrast.

The package includes light and dark semantic tokens. Add the `dark` class to an ancestor to activate the dark theme.

## Install

Install the package and its React peer dependency:

```sh
bun add @senly/ui react
```

The package requires React 18.2 or a later version.

## Use

Import the design-system stylesheet once in the application entry point:

```tsx
import "@senly/ui/styles.css";
```

Import components and their property types from the package root:

```tsx
import type { ButtonProps } from "@senly/ui";
import { Button } from "@senly/ui";

const saveButtonProps: ButtonProps = {
  variant: "default",
};

export function SaveAction() {
  return <Button {...saveButtonProps}>Save</Button>;
}
```

## Button

`Button` uses the accessible Base UI button primitive. It uses `type="button"` by default to prevent an unintended form submission.

Available variants are `default`, `secondary`, `outline`, `ghost`, `destructive`, and `link`.

Available sizes are `xs`, `sm`, `default`, `lg`, `icon-xs`, `icon-sm`, `icon`, and `icon-lg`.

Pass `type="submit"` when the button submits a form. Native button properties, events, disabled state, children, and refs pass to the primitive.

## Add a shadcn component

Run this command from the repository root:

```sh
bunx shadcn add dialog --cwd packages/ui
```

Review the generated component against the shared tokens. Then export its public API from `src/index.ts`.

## Development

Run these commands from the repository root:

```sh
bun --filter @senly/ui check
bun --filter @senly/ui build
bun --filter @senly/ui pack:dry-run
```

The build creates an ESM bundle, TypeScript declarations, and a minified stylesheet in `packages/ui/dist`.
