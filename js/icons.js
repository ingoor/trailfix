// White drawings on a 24 x 24 grid, used on the map and on the buttons.
const D = {
  tap: 'M4 10h9a4 4 0 0 1 4 4v1M4 7v6M9 10V6M6 6h6M17 18.5v2',
  drop: 'M12 3.5c3.6 4.4 5.5 7.3 5.5 10a5.5 5.5 0 0 1-11 0c0-2.7 1.9-5.6 5.5-10z',
  well: 'M5 20v-7h14v7zM5 13V8l7-4 7 4v5M12 8v5',
  gate: 'M4 20V7M20 20V7M4 10h16M4 17h16M4 17l16-7',
  bar: 'M6 20V9M4 20h4M6 12l15-5M12 10l1 2.5M16 8.5l1 2.5',
  roof: 'M3 12l9-7 9 7M6 11v9M18 11v9M9 16h6',
  tent: 'M3 19L12 5l9 14zM12 12l-4 7M12 12l4 7',
  table: 'M4 9h16M8 9l-3 10M16 9l3 10M3 14h18',
  wc: 'M8 5v.01M16 5v.01M8 9v11M16 9v11M5 9h6M13 15h6l-3-6z',
  eye: 'M3 12c5-7 13-7 18 0-5 7-13 7-18 0zM12 10.5a1.5 1.5 0 1 0 0 3 1.5 1.5 0 0 0 0-3z',
  sign: 'M12 21V4M12 6h7l2 2-2 2h-7M12 12H5l-2 2 2 2h7',
  note: 'M5 5h14v10h-8l-4 4v-4H5zM9 10h6',
  path: 'M6 20c0-5 12-4 12-9 0-4-9-2-9-7',
};
export const svg = (name, color = 'currentColor') => `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" width="24" height="24" fill="none" stroke="${color}" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="${D[name]}"/></svg>`;

/** A round map symbol as image data. */
export async function symbol(name, background, ring) {
  const size = 60, canvas = Object.assign(document.createElement('canvas'), { width: size, height: size }), g = canvas.getContext('2d');
  g.beginPath(); g.arc(30, 30, 27, 0, 7); g.fillStyle = ring; g.fill();
  g.beginPath(); g.arc(30, 30, 23, 0, 7); g.fillStyle = background; g.fill();
  const img = new Image();
  img.src = 'data:image/svg+xml,' + encodeURIComponent(svg(name, '#fff'));
  await img.decode();
  g.drawImage(img, 14, 14, 32, 32);
  return g.getImageData(0, 0, size, size);
}
