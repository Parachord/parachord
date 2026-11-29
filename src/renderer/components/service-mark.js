// src/renderer/components/service-mark.js: a service's logo on its own
// colour, the Plug-Ins tile's look in small: the same SERVICE_LOGOS mark.
// Home's setup tiles and the welcome tour draw it at 36px; the playlist
// page's sync line at 24px. Props-driven; loads under plain Node.

const Icons = require('./icons');
const { SERVICE_LOGOS } = require('./brand-logos');

const e = (...args) => React.createElement(...args);

// A wide mark (Libre.fm's wordmark) gets most of the tile's width.
const isWide = (logo) => {
  const box = String((logo.props && logo.props.viewBox) || '').split(/\s+/).map(Number);
  return box.length === 4 && box[3] > 0 && box[2] / box[3] > 1.5;
};

//   resolver  { id, color }
//   size      the tile, px (36 by default); the mark scales with it
function ServiceMark({ resolver, size = 36 }) {
  const logo = SERVICE_LOGOS[resolver.id];
  const mark = Math.round(size * (22 / 36));
  const wide = Math.round(size * (30 / 36));
  return e('span', {
    style: {
      width: `${size}px`, height: `${size}px`, borderRadius: size >= 32 ? '8px' : '6px', flexShrink: 0,
      display: 'inline-flex', alignItems: 'center', justifyContent: 'center',
      backgroundColor: resolver.color || 'var(--fill-neutral)', color: 'var(--on-accent)',
    },
  }, logo
    ? React.cloneElement(logo, { className: undefined, style: Object.assign({}, logo.props.style, isWide(logo) ? { width: `${wide}px`, height: `${wide}px` } : { width: `${mark}px`, height: `${mark}px` }) })
    : e(Icons.Music, { size: Math.round(size / 2) }));
}

module.exports = { ServiceMark };
