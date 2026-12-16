import type { ContentBundle } from '@frontline-signal/content';
import { unitShape } from './shapes';

const SVG_NS = 'http://www.w3.org/2000/svg';

function legendSvg(): SVGSVGElement {
  const svg = document.createElementNS(SVG_NS, 'svg');
  svg.setAttribute('viewBox', '0 0 26 30');
  svg.setAttribute('aria-hidden', 'true');
  svg.classList.add('legend-shape');
  return svg;
}

function item(className: string, label: string): HTMLElement {
  const element = document.createElement('span');
  element.className = `legend-item ${className}`;
  element.textContent = label;
  return element;
}

/** CP1-06b 圖例：區塊控制方、HQ、補給節點與四種兵種形狀。 */
export function createLegend(content: ContentBundle): HTMLElement {
  const legend = document.createElement('div');
  legend.className = 'legend';
  legend.setAttribute('aria-label', '地圖圖例');

  legend.append(
    item('legend-control legend-own', '我方'),
    item('legend-control legend-enemy', '敵方'),
    item('legend-control legend-neutral', '中立'),
    item('legend-hq', '⌂ HQ'),
    item('legend-node', '⬡ 補給節點'),
  );

  for (const unit of content.units.units) {
    const wrap = document.createElement('span');
    wrap.className = 'legend-item legend-unit';
    wrap.setAttribute('data-legend-unit', unit.id);
    const svg = legendSvg();
    svg.append(unitShape(unit.id, 'legend-unit-shape'));
    const text = document.createElement('span');
    text.textContent = unit.name;
    wrap.append(svg, text);
    legend.append(wrap);
  }

  return legend;
}
