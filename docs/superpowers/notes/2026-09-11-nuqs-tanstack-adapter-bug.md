# nuqs `adapters/tanstack-router` writes two query strings

Status: **confirmed a bug**, reproduced live in a browser on nuqs 2.10.1 +
`@tanstack/react-router` 1.170.34 (`router-core` 1.171.27), by swapping our
adapter for the stock one and swapping it back. No matching upstream issue
(checked 47ng/nuqs open issues for tanstack + search). Worked around in
`packages/studio/ui/src/lib/nuqs-adapter.tsx`.

## What happens

A nuqs write on a route with a dynamic segment appends a second query string
to the URL, and the route's own `validateSearch` then catches the written value
back to its default — so the control appears dead.

Clicking the data/structure toggle on
`/database/customers?schema=public&limit=25&offset=0&view=data` produced,
verbatim from the address bar:

```
/database/customers?schema=public&limit=25&offset=0&view=structure?schema=public&limit=50&offset=0&view=data
```

Note `limit=50` in the tail against `limit=25` in the head: the tail is the
destination route's _defaults_, not the search on screen. That is the tell for
where it comes from.

## Why

`nuqs/dist/adapters/tanstack-router.js`:

```js
updateUrl: useCallback((search, options) => {
  startTransition(() => {
    navigate({
      from: "/",
      to: pathname + renderQueryString(search),
      ...
```

The query string is smuggled into `to`. But `to` is a path. `buildLocation`
(`@tanstack/router-core/dist/esm/router.js:254-330`) only parses a query string
out of `dest.href`; `dest.to` goes through `resolvePathWithBase` and
`interpolatePath` untouched. The router then computes its own `nextSearch` for
the destination and appends `stringifySearch(nextSearch)`.

## Why it looks route-dependent

Because whether the tail is empty depends on whether the glued-together string
still matches a route:

- `/database/customers?schema=public&…` **still matches** `/database/$table` —
  the query string is swallowed as the `$table` param. The destination route
  resolves, its `validateSearch` supplies defaults, and those become the second
  query string.
- `/customers?limit=25&q=ruth` matches no route once the query is glued on. The
  appended search comes out empty, the mangled pathname is written verbatim,
  and the browser re-splits it correctly — so the bug is invisible there.

We hit this the hard way: a headless harness aimed at the customers route
passed while the explorer failed in a real browser. Any reproduction must use a
route with a dynamic segment.

## Suggested fix

Pass a search object rather than a query string, which is the only shape
TanStack treats as search:

```ts
navigate({
	to: pathname,
	search: objectFromSearchParams(next),
	replace: options.history === "replace",
	resetScroll: options.scroll,
	hash: (previous) => previous ?? "",
	state: (previous) => previous,
});
```

`objectFromSearchParams` must fold repeated keys into an array, or routers
configured with a custom `parseSearch` that supports repeated params
(`?filter=a&filter=b`) lose all but the last value.

## Our workaround

`packages/studio/ui/src/lib/nuqs-adapter.tsx` builds that adapter with
`unstable_createAdapterProvider` and reads from the router's parsed search, so
repeated params survive the round trip. Drop it and return to the stock adapter
once upstream ships a fix.
