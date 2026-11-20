import { bindScroll } from '@webflow/scrubreel/scroll';
import * as THREE from 'three';
import { mountWith } from '../shared/sections';
import type { Driven, Host, Picture } from '../shared/types';

export function drive({ id, canvas, stage, section, reels }: Picture): Driven {
	const renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true });
	renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
	renderer.setSize(stage.clientWidth, stage.clientHeight);
	canvas.replaceWith(renderer.domElement);
	const scene = new THREE.Scene();
	const camera = new THREE.PerspectiveCamera(40, stage.clientWidth / stage.clientHeight, 0.1, 100);
	camera.position.z = 3;
	const texture = new THREE.VideoFrameTexture();
	texture.colorSpace = THREE.SRGBColorSpace;
	const blank = document.createElement('canvas');
	const plane = new THREE.Mesh(
		new THREE.PlaneGeometry(2.4, 1.35),
		new THREE.MeshBasicMaterial({ map: texture })
	);
	// Not drawn until there is a frame to put on it, so the poster shows through.
	plane.visible = false;
	scene.add(plane);
	const onFrame = (frame: VideoFrame) => {
		texture.setFrame(frame);
		renderer.initTexture(texture);
		texture.image = blank;
		plane.visible = true;
	};
	const reel = reels.attach(id, onFrame);
	let progress = 0;
	const unbind = bindScroll({ setProgress: (p) => reel.setProgress((progress = p)) }, section);
	const observer = new ResizeObserver(() => {
		renderer.setSize(stage.clientWidth, stage.clientHeight);
		camera.aspect = stage.clientWidth / stage.clientHeight;
		camera.updateProjectionMatrix();
	});
	observer.observe(stage);
	let frame = requestAnimationFrame(function draw() {
		plane.rotation.y = (progress - 0.5) * 0.8;
		plane.rotation.x = (progress - 0.5) * -0.3;
		renderer.render(scene, camera);
		frame = requestAnimationFrame(draw);
	});
	return {
		stop() {
			cancelAnimationFrame(frame);
			observer.disconnect();
			unbind();
			reel.dispose();
			renderer.dispose();
			renderer.domElement.remove();
		}
	};
}

export const mount: Host['mount'] = (root, request) => mountWith(root, request, drive);
