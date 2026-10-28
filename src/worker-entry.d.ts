/**
 * The decode worker script: fetch, container parsing and every `VideoDecoder` run in it, off
 * the main thread. It is one self-contained file with no exports, so it can be served from any
 * same-origin URL a session is pointed at (`SessionOptions.worker`).
 */
export {};
