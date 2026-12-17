/** 印刷紙圖的地形圖樣。所有線條皆以固定 SVG 幾何產生，不使用圖片素材。 */
const NS = 'http://www.w3.org/2000/svg';

function element<K extends keyof SVGElementTagNameMap>(
  tag: K,
  attrs: Record<string, string | number>,
): SVGElementTagNameMap[K] {
  const node = document.createElementNS(NS, tag);
  for (const [key, value] of Object.entries(attrs)) node.setAttribute(key, String(value));
  return node;
}

export function createTerrain(width: number, height: number, mapName: string): SVGGElement {
  const terrain = element('g', {
    class: 'map-terrain',
    'aria-hidden': 'true',
    'pointer-events': 'none',
  });
  terrain.append(element('rect', { class: 'map-paper', x: 0, y: 0, width, height }));
  const fields = element('g', { class: 'map-fields' });
  for (let row = 0; row < 6; row += 1) {
    for (let col = 0; col < 9; col += 1) {
      const x = col * 91 - 25 + (row % 2) * 16;
      const y = row * 95 - 18;
      const variant = (row * 7 + col * 3) % 4;
      fields.append(
        element('path', {
          class: `map-field field-${variant}`,
          d: `M ${x} ${y + 8} l 60 -8 19 39 -67 12 z`,
        }),
      );
    }
  }
  terrain.append(fields);
  const contours = element('g', { class: 'map-contours' });
  for (let i = 0; i < 13; i += 1) {
    const y = 20 + i * 40;
    contours.append(
      element('path', {
        d: `M -30 ${y} C 90 ${y - 31}, 132 ${y + 25}, 229 ${y + 3} S 370 ${y - 27}, 477 ${y + 4} S 650 ${y + 30}, 770 ${y - 9}`,
      }),
    );
  }
  terrain.append(contours);
  const trees = element('g', { class: 'map-forest' });
  for (let i = 0; i < 78; i += 1) {
    const x = 26 + ((i * 83 + (i % 5) * 19) % Math.max(1, width - 45));
    const y = 15 + ((i * 47 + (i % 7) * 13) % Math.max(1, height - 30));
    trees.append(element('path', { d: `M ${x} ${y + 5} l 3 -7 3 7 z M ${x + 3} ${y + 5} v 2` }));
  }
  terrain.append(trees);
  const title = element('text', { class: 'map-imprint', x: 16, y: 23 });
  title.textContent = `${mapName.toUpperCase()}  /  FIELD MAP`;
  terrain.append(title);
  const note = element('text', { class: 'map-note', x: width - 16, y: 23, 'text-anchor': 'end' });
  note.textContent = 'TACTICAL SURVEY  •  1 : 50 000';
  terrain.append(note);
  return terrain;
}
