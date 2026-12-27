# web: a page for people, and a bridge for any UI

An app's tools are for agents and the command line. This plugin adds a page in the browser. After you load it, the
tool `address` gives the link: `memo web.address`, for an app called memo. The link contains a key, which the browser
remembers, so after the first visit the plain address is enough.

It listens only on this computer. Anyone who has the link can do whatever the app can. Every endpoint below needs the
cookie that the link sets, and refuses requests from other origins.

## Day 1: page.html

With no build step, the page is `page.html`, beside `server.ts`: a dark workbench with three tabs.

- **Tools**: each tool as a form. **Run** calls it; **Stream** shows its pieces as they come.
- **Inspector**: running plugins, calls in flight and contributions, from `host/inspect`.
- **Panels**: the `ui.panel` contributions plugins have registered.

A dot shows whether the page is connected, and a footer lists live events. Change the file into the screen your app
needs, then load. Open pages refresh by themselves. In the page or the console, `await use('notes.save', { text: 'Milk' })`
calls any tool.

## Bring your own UI (React + shadcn, Vite, Svelte, …)

The server picks the screen in this order:

1. `UI_DEV_URL` is set, for example `UI_DEV_URL=http://localhost:5173`: GET requests other than `/api/*`, `/sdk.js` and
   the endpoints listed below go to that dev server. Its websocket goes there too, so hot reload works. The key cookie
   is not forwarded.
2. A built UI: `ui/dist/index.html` in the app's folder, or `dist/index.html` beside `server.ts`. Its files are served
   with their MIME types. A path with no extension that isn't a file gets `index.html`, for client-side routing. A
   missing asset gets a 404. Nothing outside `dist/` is served.
3. Otherwise `page.html`.

Open the app through the `web.address` link, not the dev server's own port, so that the cookie and origin match. In
the UI, use the SDK. It has no dependencies and works with any framework:

```js
import { call, stream, onEvent, inspect, panels, tools } from '/sdk.js'

await call('notes.save', { text: 'Milk' })              // the answer, or throws with the tool's words
await stream('model.say', { text }, (piece) => {})      // each piece, then the answer; 4th arg { signal }
const stop = onEvent(({ hook, value }) => {})           // liquid.changed, .told, .plugin.ended, .contributions.changed
```

Bundlers try to resolve `/sdk.js` themselves. With Vite, mark it external (`build.rollupOptions.external: ['/sdk.js']`)
or load it with `await import(/* @vite-ignore */ '/sdk.js')`. You can also copy the calls into your own code, since
they are plain `fetch` calls. This has not been tried against a real Vite project yet.

## Endpoints

| | |
|---|---|
| `GET /api/tools` | Tools the page may call (all but `web.address`) |
| `POST /api/call` | `{ tool, input }` → `{ value }` or `{ error }` |
| `POST /api/stream` | `{ tool, input }` → SSE: `{"piece":…}`…, then `{"done":true,"value":…}` or `{"error":…}` |
| `GET /api/events` | SSE of `{ hook, value }` for the hooks in `plugin.json` |
| `GET /api/inspect` | `{ programs, calls, contributions }` |
| `GET /api/panels` | Contributions of kind `ui.panel` (`[]` if unavailable) |
| `GET /sdk.js` | The browser SDK |

The first endpoints still work: `GET /tools`, `POST /call` and `GET /events`. `/events` sends `{ changed }` or
`{ told }`.
