import type { UnitTypeId } from '@frontline-signal/sim';

const SVG_NS = 'http://www.w3.org/2000/svg';

/** 四種兵種的灰盒形狀；棋盤與圖例共用，確保圖例和棋子一致。 */
export function unitShape(unitType: UnitTypeId, className = 'token-shape'): SVGElement {
  const element = (name: keyof SVGElementTagNameMap, attrs: Record<string, string | number>) => {
    const node = document.createElementNS(SVG_NS, name);
    for (const [key, value] of Object.entries(attrs)) node.setAttribute(key, String(value));
    return node;
  };

  switch (unitType) {
    case 'infantry':
      return element('circle', { class: className, cx: 13, cy: 15, r: 7 });
    case 'recon':
      return element('polygon', { class: className, points: '13,6 20,23 6,23' });
    case 'armor':
      return element('rect', {
        class: className,
        x: 6,
        y: 8,
        width: 14,
        height: 14,
        rx: 2,
      });
    case 'artillery':
      return element('polygon', { class: className, points: '13,5 21,15 13,25 5,15' });
    default:
      return element('rect', {
        class: className,
        x: 6,
        y: 8,
        width: 14,
        height: 14,
        rx: 7,
      });
  }
}
