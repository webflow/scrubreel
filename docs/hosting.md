# Hosting `.reel` files

The progressive path (decoding frame 0 while the rest of the file is still
downloading, and seeking to the frame a visitor lands on) rests on the host
answering HTTP Range requests properly. Everything degrades gracefully without
it, but "gracefully" means waiting for the whole file. When that happens the
library warns in the console, once per host, with the reason:
`[scrubreel] W3 <url> <reason>`. `docs/messages.md` says what each reason code
(`R1` to `R9`) means.

## Requirements

**Range, with the suffix form.** The header sits at the END of a `.reel`, so
the first request is `Range: bytes=-65536` and it must come back as
`206 Partial Content` with a `Content-Range: bytes <total-65536>-<total-1>/<total>`
header. Two hosts are known to get this wrong:

- Vite's static middleware answers the suffix form with the _first_ N bytes.
  The `@webflow/scrubreel/vite` plugin exists for this; use it in `vite dev` and
  `vite preview`. Without it, the player asks again from the explicit offset
  the answer's size gives. That works, at one more request per reel, and the
  console says so once per host (`W17`). Any host that misreads only the
  suffix form gets the same second ask.
- Cloudflare Workers Static Assets answers `200` with the whole file for any
  Range. Put the bytes somewhere that serves real 206s (R2 does), or run a
  Worker ahead of the assets for the `.reel` paths alone and cut the span out
  of the binding's answer, which is what this repo's own demos do:
  `examples/demos/worker.ts`.

Test with a **GET**. `curl -I` sends a HEAD, and servers routinely answer
HEAD+Range with a plain 200 even where Range works. Test from outside the
browser, too: a page that has had the reel once plays it from its own store
without asking the host again.

```bash
curl -s -o /dev/null -D - -H 'Range: bytes=-65536' https://media.example.com/reels/hero-1280-h265.reel | head -8
```

Or let the CLI do the probes and read the verdicts. When the suffix form comes
back with the wrong span, it also tries the second ask the player would make.
It sends no `Origin` and asks only with Range, so it sees neither a CORS policy
nor compression of a plain answer; the console warning above names those:

```bash
scrubreel check https://media.example.com/reels/hero-1280-h265.reel
```

**No compression.** Serve `.reel` as `application/octet-stream` with no
`Content-Encoding`. The file is already entropy-coded, and a transfer
encoding makes `Content-Length` disagree with the size the header tail
declared: the one case where writing into a final-size buffer would corrupt
silently, so the loader refuses the progressive buffer by design. CDNs skip
on-the-fly compression for octet-stream, which is the reason for the type.

A reel on the page's own origin is asked for with `Range: bytes=0-`, and a
browser asks for a ranged answer uncompressed (`Accept-Encoding: identity`).
So a host that compresses only plain answers, as GitHub Pages does for
octet-stream, still serves the reel in pieces. A reel on another origin is
asked for without Range, so that host must not compress it.

**CORS, when the bytes are on another origin.**

- `Range` is not a CORS-safelisted request header, so it triggers a
  preflight: `range` must be in the allowed headers, and the preflight
  max-age should be long or every reel pays an extra round trip.
- `Content-Range` is not a safelisted _response_ header: without it in the
  exposed headers the loader cannot read the file size and falls back to
  whole-file loading, the exact failure you moved the bytes to fix.
- Posters drawn to a canvas or uploaded to WebGL need `crossorigin="anonymous"`
  and the same policy. A missing policy shows up as black posters, not 404s.

An S3/R2-style policy that covers it:

```json
[
	{
		"AllowedOrigins": ["https://example.com", "https://staging.example.com"],
		"AllowedMethods": ["GET", "HEAD"],
		"AllowedHeaders": ["range"],
		"ExposeHeaders": ["content-range", "content-length", "accept-ranges"],
		"MaxAgeSeconds": 86400
	}
]
```

**Cache forever, by URL.** The encoder writes every file name into the
manifest with a `?v=<hash8>` content hash, which is what earns the files an
immutable year (`Cache-Control: public, max-age=31536000, immutable`). The
manifest itself is the one mutable file, since it names every hash, so serve it
`no-cache`, and keep it on your own origin if the bytes are elsewhere.

The library asks for a reel's header with `cache: 'no-store'`, so that request
goes to the network whatever the host's caching: Chrome's HTTP cache lets one
request at a time write an entry, and would otherwise hold the header's Range
request until the body of the same URL had finished, for up to 20 seconds. The
body itself, and the ranges a seek asks for, are cached as the host says.
`configure({ keepTails: n })` keeps the headers of the last `n` reels opened, a
few KB each, so a reel opened again after `evict()` makes no header request
and its body comes from the HTTP cache. Only for URLs whose bytes never change,
which the `?v=` hash sees to.

**Never overwrite bytes under a URL a live page may be reading.** Edge caches
keep old bytes under old `?v=` URLs while misses and fresh Range windows pull
new ones, and a file stitched from both does not decode. Upload a re-encode to
a new prefix (`reels-v2`, `reels-v3`, …) and flip the base URL with it; delete
the old prefix only once nothing deployed reads it.

## The worker

`scrubreel` decodes in a dedicated worker by default. Workers must be
same-origin, so a page whose JavaScript is served from a CDN needs to either
pass `configure({ worker })` a same-origin URL, or use a blob trampoline
(`new Worker(URL.createObjectURL(new Blob([`import "${cdnUrl}"`], { type: 'text/javascript' })), { type: 'module' })`),
which needs `worker-src blob:` in the CSP. The default path needs only
`worker-src 'self'` (or `script-src 'self'` as its fallback). A worker that
cannot load falls back to main-thread decode within one event-loop turn, and
`decodeMode()` says which side you ended up on.

## Content Security Policy

- `worker-src 'self'` for the decode worker.
- `connect-src` for the origin the `.reel` bytes come from.
- `img-src` for the poster origin.
