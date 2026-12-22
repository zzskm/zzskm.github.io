// Which quality level (studio.js) fits this machine: a first guess, a measured correction at the start, and a step
// down when frames stay slow. `?quality=high|medium|low` fixes it.
import { LEVELS, ORDER } from './studio.js';

const SOFTWARE = /swiftshader|llvmpipe|software|basic render/i;
const START_MS = { high: 15, medium: 24 }; // a level is kept at the start if a frame takes less than this
const SLOW_MS = { high: 26, medium: 34 }; // and later while the frames of a movement stay below this

export function chooseLevel(renderer) {
  const wanted = new URLSearchParams(location.search).get('quality');
  const gl = renderer.getContext();
  const info = gl.getExtension('WEBGL_debug_renderer_info');
  const gpu = String(gl.getParameter(info ? info.UNMASKED_RENDERER_WEBGL : gl.RENDERER));
  if (Object.hasOwn(LEVELS, wanted ?? '')) return { level: wanted, fixed: true, gpu };

  const phone = matchMedia('(pointer: coarse)').matches && Math.min(screen.width, screen.height) < 900;
  const weak = (navigator.deviceMemory ?? 8) <= 3 || (navigator.hardwareConcurrency ?? 8) <= 4;
  const level = SOFTWARE.test(gpu) ? 'low' : phone ? (weak ? 'low' : 'medium') : 'high';
  return {
    level,
    fixed: false,
    gpu,
    /** Time a few frames of the first view and go down until they are quick enough. */
    settle(studio) {
      if (studio.level === 'low') return 'low';
      const ms = studio.time();
      if (ms <= START_MS[studio.level]) return studio.level;
      return studio.level === 'high' && ms <= START_MS.high * 3 ? 'medium' : 'low';
    },
  };
}

/** Median time between the frames of a movement; add() names the next lower level when it stays too slow. */
export function watchFrames(count = 30) {
  let times = [];
  let last = null;
  return {
    rest() { last = null; },
    add(now, level) {
      if (last !== null && now - last < 400) times.push(now - last);
      last = now;
      if (times.length < count) return null;
      const median = times.sort((a, b) => a - b)[count >> 1];
      times = [];
      return level !== 'low' && median > SLOW_MS[level] ? ORDER[ORDER.indexOf(level) - 1] : null;
    },
  };
}
