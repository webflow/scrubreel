import type { ReelHeader } from './container';
import { fitRect, sizeCanvas, type CanvasFit } from './fit';
import { fail } from './log';
import type { CanvasSink } from './sink';

export interface WebGLSinkOptions {
	/** Default 'cover'; 'contain' for a stacked alpha reel. */
	fit?: CanvasFit;
	/** Focal point `[x, y]` for cover crops and contain placement, 0..1 each. Default center. */
	align?: [number, number];
	/** Backing-store scale. Default `devicePixelRatio`. */
	dpr?: number;
	/** Clear color, 0..1 RGBA. Default transparent black. */
	background?: [number, number, number, number] | null;
	/** Whether the frames are stacked color over matte. Default: the header's `alpha`. */
	stacked?: boolean;
	/** Context attributes. `preserveDrawingBuffer` for `readPixels` after the draw. */
	context?: WebGLContextAttributes;
}

export interface WebGLSink extends CanvasSink {
	readonly gl: WebGLRenderingContext | WebGL2RenderingContext;
	/** True while the context is lost. Frames are skipped until it is restored. */
	readonly lost: boolean;
}

const VERTEX = `
attribute vec2 a_pos;
varying vec2 v_uv;
void main() {
	// Clip space y is up; texture rows come in top-first, so flip once here.
	v_uv = vec2(a_pos.x * 0.5 + 0.5, 0.5 - a_pos.y * 0.5);
	gl_Position = vec4(a_pos, 0.0, 1.0);
}`;

const FRAGMENT = `
precision mediump float;
uniform sampler2D u_tex;
uniform vec4 u_src;      // source rect in texture space: x, y, w, h
uniform float u_stacked; // 1.0: the matte sits half a frame below the color
varying vec2 v_uv;
void main() {
	vec2 uv = u_src.xy + v_uv * u_src.zw;
	vec4 c = texture2D(u_tex, uv);
	float a = u_stacked > 0.5 ? texture2D(u_tex, vec2(uv.x, uv.y + 0.5)).r : 1.0;
	gl_FragColor = vec4(c.rgb * a, a);
}`;

/**
 * A sink that draws decoded frames through WebGL, turning a stacked alpha reel's matte into
 * transparency. The picture is premultiplied and blended over `background`. Throws when the
 * canvas cannot give a WebGL context.
 *
 * The backing store is sized once, at creation, from the canvas's CSS box. Call `resize()` when
 * the box changes. Size the canvas with CSS: an unstyled canvas takes its box from its own
 * backing store, so each `resize()` multiplies it by `dpr`. After a context loss the sink rebuilds
 * itself on restore. Call `reel.repaint()` then, as after a resize.
 */
export function createWebGLSink(
	canvas: HTMLCanvasElement | OffscreenCanvas,
	options: WebGLSinkOptions = {}
): WebGLSink {
	const align = options.align ?? [0.5, 0.5];
	const dpr = options.dpr ?? (typeof devicePixelRatio === 'number' ? devicePixelRatio : 1);
	const background = options.background ?? [0, 0, 0, 0];
	const attrs: WebGLContextAttributes = {
		alpha: true,
		premultipliedAlpha: true,
		antialias: false,
		...options.context
	};
	const gl = (canvas.getContext('webgl2', attrs) ?? canvas.getContext('webgl', attrs)) as
		WebGL2RenderingContext | WebGLRenderingContext | null;
	if (!gl) throw fail('E24');

	let program: WebGLProgram | null = null;
	let texture: WebGLTexture | null = null;
	let uSrc: WebGLUniformLocation | null = null;
	let uStacked: WebGLUniformLocation | null = null;
	let lost = false;
	let disposed = false;

	const setup = () => {
		const compile = (type: number, source: string) => {
			const shader = gl.createShader(type)!;
			gl.shaderSource(shader, source);
			gl.compileShader(shader);
			if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
				throw fail('E25', gl.getShaderInfoLog(shader) ?? '');
			}
			return shader;
		};
		program = gl.createProgram()!;
		gl.attachShader(program, compile(gl.VERTEX_SHADER, VERTEX));
		gl.attachShader(program, compile(gl.FRAGMENT_SHADER, FRAGMENT));
		gl.bindAttribLocation(program, 0, 'a_pos');
		gl.linkProgram(program);
		if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
			throw fail('E26', gl.getProgramInfoLog(program) ?? '');
		}
		gl.useProgram(program);
		uSrc = gl.getUniformLocation(program, 'u_src');
		uStacked = gl.getUniformLocation(program, 'u_stacked');
		gl.uniform1i(gl.getUniformLocation(program, 'u_tex'), 0);

		const quad = gl.createBuffer();
		gl.bindBuffer(gl.ARRAY_BUFFER, quad);
		gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), gl.STATIC_DRAW);
		gl.enableVertexAttribArray(0);
		gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);

		texture = gl.createTexture();
		gl.activeTexture(gl.TEXTURE0);
		gl.bindTexture(gl.TEXTURE_2D, texture);
		gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
		gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
		gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
		gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
		gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
		gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
		gl.enable(gl.BLEND);
		gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
		gl.disable(gl.DEPTH_TEST);
		gl.clearColor(background[0], background[1], background[2], background[3]);
	};
	setup();

	const onLost = (event: Event) => {
		event.preventDefault();
		lost = true;
	};
	const onRestored = () => {
		lost = false;
		setup();
	};
	if (typeof HTMLCanvasElement !== 'undefined' && canvas instanceof HTMLCanvasElement) {
		canvas.addEventListener('webglcontextlost', onLost);
		canvas.addEventListener('webglcontextrestored', onRestored);
	}

	const resize = (width?: number, height?: number): boolean =>
		!disposed && sizeCanvas(canvas, dpr, width, height);
	resize();

	const clear = () => {
		if (disposed || lost) return;
		gl.viewport(0, 0, canvas.width, canvas.height);
		gl.disable(gl.SCISSOR_TEST);
		gl.clear(gl.COLOR_BUFFER_BIT);
	};

	return {
		gl,
		get lost() {
			return lost;
		},
		onFrame(frame, _index, header) {
			if (disposed || lost || !program || !texture) return;
			const stacked = options.stacked ?? header?.alpha === 'stacked';
			const fit = options.fit ?? (stacked ? 'contain' : 'cover');
			const W = canvas.width;
			const H = canvas.height;
			const source = frame as VideoFrame | HTMLCanvasElement | OffscreenCanvas;
			const fw = 'displayWidth' in source ? source.displayWidth : source.width;
			const fh = 'displayHeight' in source ? source.displayHeight : source.height;
			const visibleH = stacked ? fh / 2 : fh;
			const r = fitRect(fit, fw, visibleH, W, H, align);

			gl.bindTexture(gl.TEXTURE_2D, texture);
			gl.texImage2D(
				gl.TEXTURE_2D,
				0,
				gl.RGBA,
				gl.RGBA,
				gl.UNSIGNED_BYTE,
				frame as unknown as TexImageSource
			);
			gl.useProgram(program);
			gl.uniform1f(uStacked, stacked ? 1 : 0);
			gl.uniform4f(uSrc, r.sx / fw, r.sy / fh, r.sw / fw, r.sh / fh);

			gl.viewport(0, 0, W, H);
			gl.disable(gl.SCISSOR_TEST);
			gl.clear(gl.COLOR_BUFFER_BIT);
			gl.viewport(
				Math.round(r.dx),
				Math.round(H - r.dy - r.dh),
				Math.round(r.dw),
				Math.round(r.dh)
			);
			gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
		},
		resize,
		clear,
		dispose() {
			if (disposed) return;
			disposed = true;
			if (typeof HTMLCanvasElement !== 'undefined' && canvas instanceof HTMLCanvasElement) {
				canvas.removeEventListener('webglcontextlost', onLost);
				canvas.removeEventListener('webglcontextrestored', onRestored);
			}
			if (texture) gl.deleteTexture(texture);
			if (program) gl.deleteProgram(program);
			texture = null;
			program = null;
		}
	};
}
