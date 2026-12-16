import type { UnitTypeId } from '@frontline-signal/sim';

const SVG_NS = 'http://www.w3.org/2000/svg';

/** 兵種採軍事地圖符號：步兵交叉、偵察斜線、裝甲橢圓、火砲實心點。 */
export function unitShape(unitType: UnitTypeId, className = 'token-shape'): SVGElement {
  const group = document.createElementNS(SVG_NS, 'g');
  group.setAttribute('class', className);
  const frame = document.createElementNS(SVG_NS, 'rect');
  for (const [name, value] of Object.entries({ x: 5, y: 8, width: 16, height: 14 }))
    frame.setAttribute(name, String(value));
  group.append(frame);
  if (unitType === 'artillery') {
    const dot = document.createElementNS(SVG_NS, 'circle');
    dot.setAttribute('cx', '13');
    dot.setAttribute('cy', '15');
    dot.setAttribute('r', '2.5');
    dot.setAttribute('class', 'symbol-dot');
    group.append(dot);
  } else if (unitType === 'armor') {
    const oval = document.createElementNS(SVG_NS, 'ellipse');
    oval.setAttribute('cx', '13');
    oval.setAttribute('cy', '15');
    oval.setAttribute('rx', '5');
    oval.setAttribute('ry', '3');
    group.append(oval);
  } else {
    const line = document.createElementNS(SVG_NS, 'path');
    line.setAttribute(
      'd',
      unitType === 'infantry' ? 'M 6 9 L 20 21 M 20 9 L 6 21' : 'M 6 21 L 20 9',
    );
    group.append(line);
  }
  return group;
}
