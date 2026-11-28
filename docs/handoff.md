# The parse-time handoff

A reel's download normally starts once your bundle has loaded, run its probes,
fetched the manifest and picked a rung. On a cold visit that is several round
trips after the HTML arrived. The handoff moves the first reel's download to
HTML-parse time: an inline script starts the body and header-tail fetches and
parks the in-flight `Response`s where the session can find them; the session
adopts them by URL when the reel is opened.

## The artifact

`@webflow/scrubreel/handoff` is an IIFE of under 4 KB (`dist/handoff.js`) carrying the same
`probeReelSupport`, `suggestTarget` and `pickVariant` the runtime uses, so the
parse-time pick cannot drift from the app's. Inline it in the `<head>`, right
after the viewport `<meta>`, and call it. The pick reads the viewport's width,
which a phone takes from that tag: above it, a phone reports a desktop width
and the handoff downloads a rung the page never opens.

```html
<meta name="viewport" content="width=device-width, initial-scale=1" />
<script>
	/* contents of node_modules/@webflow/scrubreel/dist/handoff.js */
</script>
<script>
	scrubreelHandoff.start({ manifest: '/reels/manifest.json', reel: 'hero' });
</script>
```

With Vite, the plugin does the inlining for every HTML entry, in the same place:

```ts
import { scrubreelHandoffPlugin, scrubreelRangePlugin } from '@webflow/scrubreel/vite';
export default defineConfig({
	plugins: [
		scrubreelRangePlugin(),
		scrubreelHandoffPlugin({ manifest: '/reels/manifest.json', reel: 'hero' })
	]
});
```

Other bundlers: `import handoff from '@webflow/scrubreel/handoff?raw'` (or read the
file at build time) and emit it into the page.

`start(options)` fetches the manifest and probes codecs in parallel, picks
the rung exactly as `pickVariant` would for `suggestTarget(window)`, starts
the two fetches, and parks them under `window.__scrubreel.handoffs[url]`. It
resolves with the URL, or `null` when a gate closed (no WebCodecs, reduced
motion, save-data), nothing decodes here, or the manifest could not be read.
It never throws into the page.

| Option                                    |                                                                                                                                                              |
| ----------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `manifest`                                | URL of `manifest.json`                                                                                                                                       |
| `base`                                    | where the reel files live; default the manifest's directory                                                                                                  |
| `reel`                                    | reel id; default the first                                                                                                                                   |
| `codecs`, `maxWidth`, `orientation`       | skip the probe / cap the rung / override the orientation                                                                                                     |
| `env`                                     | override what `suggestTarget` reads from the window                                                                                                          |
| `respectReducedMotion`, `respectSaveData` | the gates; default true                                                                                                                                      |
| `tailBytes`, `timeoutMs`                  | the header range and the probe bound                                                                                                                         |
| `persist`                                 | skip the fetch when the persistent store already holds the file; default true (the store named `scrubreel`), a string names another store, false never looks |

Write the options as JavaScript, not through `JSON.stringify`, wherever a value
is `Infinity`: JSON has none, so `env: { width: Infinity }` arrives as `null`
and the viewport's width is read instead. `scrubreelHandoffPlugin` stringifies
its options, so `Infinity` cannot be passed through it.

Then in the app, `openReel(url)` / `prefetchReel(url)` with the same URL
adopts it. The URL has to be byte-identical, query string included: compute
it the same way (`resolveReelUrl(base, variant.file)` against the same
manifest), or read back what the handoff chose from
`Object.keys(window.__scrubreel.handoffs)`.

## By hand

For a page that names its reel server-side, the whole thing is a dozen lines
with no library code at parse time:

```html
<script>
	(function () {
		function startReelHandoff(url) {
			if (typeof VideoDecoder === 'undefined') return; // nothing will read it
			var c = new AbortController();
			var body = fetch(url, {
				signal: c.signal,
				priority: 'high',
				// Sent uncompressed by a host that compresses plain answers. Same origin only.
				headers: { Range: 'bytes=0-' }
			});
			var tail = fetch(url, {
				signal: c.signal,
				headers: { Range: 'bytes=-65536' },
				// Or Chrome holds this request until the body has finished.
				cache: 'no-store'
			});
			body.catch(function () {});
			tail.catch(function () {});
			var reg = (window.__scrubreel = window.__scrubreel || { handoffs: {} });
			reg.handoffs[url] = {
				url: url,
				body: body,
				tail: tail,
				abort: function () {
					c.abort();
				}
			};
		}
		startReelHandoff('/reels/hero-1280-h265.reel?v=9c9d96d2');
	})();
</script>
```

Add `<link rel="preconnect" href="https://media.example.com" crossorigin>`
above either form when the bytes are cross-origin, so the handshake runs
under the manifest fetch rather than after it.

## Adoption

With the default `handoffs: 'auto'`, `openReel(url)` and `prefetchReel(url)`
look up `window.__scrubreel.handoffs[url]`, take it (a `Response` body can be
read once, so whoever takes it owns it) and adopt it before fetching anything.
In worker mode the body is pumped into the worker as transferred chunks; on
the main thread it is adopted directly.

`handoffs: 'manual'` leaves that to you: `adoptHandoff(handoff, expectedUrl)`
adopts only when the URLs match and cancels otherwise, answering `false`.
`takeHandoff(url)`, `takeHandoffs()`, `discardHandoff(h)` and
`discardHandoffs()` manage the registry; call `discardHandoffs()` on the paths
where nothing will ever be adopted (no codec, reduced motion, save-data) so
the page does not finish downloading megabytes nobody will read.

## Limits

An adopted source cannot seek. Its body is pushed in from a stream the library
does not own, so abandoning it to re-aim at a landing frame is not possible.
That is the right trade for a reel entered at frame 0, the only reel worth
handing off. Every other reel comes through the normal path and seeks freely.
