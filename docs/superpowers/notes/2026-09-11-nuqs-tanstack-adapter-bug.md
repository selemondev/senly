# nuqs `adapters/tanstack-router` writes two query strings

Status: reproduced locally on nuqs 2.10.1 + @tanstack/react-router 1.170.34.
Worked around in `packages/studio/ui/src/lib/nuqs-adapter.tsx`. Not yet filed
upstream — draft below is ready to post to https://github.com/47ng/nuqs.

## What happens

On a route whose `validateSearch` fills defaults, every nuqs write appends a
second query string to the URL, and the route's own validation then catches the
written value straight back to its default — so the control appears dead.

Clicking the data/structure toggle on
`/database/customers?schema=public&limit=25&offset=0&view=data` produced:

```
/database/customers?schema=public&limit=25&offset=0&view=structure?schema=public&limit=50&offset=0&view=data
```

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

The query string is smuggled into `to`. `@tanstack/router-core` never splits a
`?` back out of `to`: it keeps the whole string as the pathname, then appends
`stringifySearch(...)` of the destination route's own resolved search. When the
destination route's `validateSearch` supplies defaults, that resolved search is
non-empty, so the result is `path?a=1` + `?b=2`.

## Reproduction notes

It needs the destination route to resolve a non-empty search. A route that
resolves to `{}` writes the mangled pathname verbatim and the browser re-splits
it correctly, which is why a narrow harness can miss it — we first saw a script
pass on one route while a real browser failed on another. Verify in a browser.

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
repeated params survive the round trip. Drop it and go back to the stock
adapter once upstream ships a fix.
