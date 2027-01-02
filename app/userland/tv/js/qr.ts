// A QR code as a picture, for a phone's camera to open.

import qrcode from 'qrcode-generator';

let drawn: { text: string; el: SVGElement } | null = null;

export function qrOf(text: string): SVGElement {
  if (drawn?.text === text) return drawn.el;
  const q = qrcode(0, 'M');
  q.addData(text);
  q.make();
  const n = q.getModuleCount();
  let d = '';
  for (let y = 0; y < n; y++) for (let x = 0; x < n; x++) if (q.isDark(y, x)) d += `M${x} ${y}h1v1h-1z`;
  const el = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  el.setAttribute('viewBox', `0 0 ${n} ${n}`);
  el.setAttribute('role', 'img');
  el.setAttribute('aria-label', 'QR code to scan with a phone');
  el.setAttribute('shape-rendering', 'crispEdges');
  el.innerHTML = `<path d="${d}"/>`;
  drawn = { text, el };
  return el;
}
