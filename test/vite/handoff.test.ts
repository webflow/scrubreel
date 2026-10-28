import { describe, expect, it } from 'vitest';
import type { HtmlTagDescriptor, IndexHtmlTransformContext } from 'vite';
import { scrubreelHandoffPlugin } from '../../src/vite';

type Transform = (html: string, ctx: IndexHtmlTransformContext) => string | HtmlTagDescriptor[];

const transform = (html: string, filename = '/site/index.html') =>
	(
		scrubreelHandoffPlugin({ manifest: '/reels/manifest.json', reel: 'hero', source: 'HANDOFF' })
			.transformIndexHtml as Transform
	)(html, { filename, path: '/' } as IndexHtmlTransformContext);

describe('scrubreelHandoffPlugin', () => {
	it('puts the handoff right after the viewport meta, which a phone reads its width from', () => {
		const html =
			'<!doctype html><html><head><meta charset="utf-8" />\n<meta name="viewport" content="width=device-width, initial-scale=1" />\n<title>x</title><link rel="stylesheet" href="/a.css" /></head></html>';
		const out = transform(html) as string;
		const script =
			'<script>HANDOFF\nscrubreelHandoff.start({"manifest":"/reels/manifest.json","reel":"hero"});</script>';

		expect(typeof out).toBe('string');
		expect(out.indexOf(script)).toBeGreaterThan(out.indexOf('name="viewport"'));
		expect(out.indexOf(script)).toBeLessThan(out.indexOf('<title>'));
		expect(out.replace(`\n${script}`, '')).toBe(html);
	});

	it('goes first in the head of a page without one', () => {
		expect(transform('<html><head><title>x</title></head></html>')).toEqual([
			{
				tag: 'script',
				injectTo: 'head-prepend',
				children:
					'HANDOFF\nscrubreelHandoff.start({"manifest":"/reels/manifest.json","reel":"hero"});'
			}
		]);
	});

	it('leaves out the entries `include` turns down', () => {
		const plugin = scrubreelHandoffPlugin({
			manifest: '/m.json',
			source: 'HANDOFF',
			include: (file) => file.endsWith('index.html')
		});
		expect(
			(plugin.transformIndexHtml as Transform)('<meta name="viewport">', {
				filename: '/site/about.html'
			} as IndexHtmlTransformContext)
		).toEqual([]);
	});
});
