import { Scrubreel } from 'scrubreel';
import { bindScroll } from 'scrubreel/scroll';

document.querySelector('.footer__year').textContent = String(new Date().getFullYear());

const reels = new Scrubreel({
	wrapper: '#hero .stage',
	reels: 'hero',
	manifest: '/reels/manifest.json'
});

bindScroll(reels.target(), document.querySelector('#hero'));
