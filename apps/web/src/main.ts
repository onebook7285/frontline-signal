// 前端進入點：CP1-06 灰盒畫面，接 packages/sim 的真資料 GameLoop 與 B 方 AI。
import { cp1Content } from '@frontline-signal/content';
import { createApp } from './app';
import { DEFAULT_SEED, SimSession } from './game/sim-session';
import './styles.css';

const root = document.querySelector<HTMLElement>('#app');
if (!root) throw new Error('找不到 #app');

/** 讀 URL 的整數參數；seed 允許 0，speed 至少 1。 */
function integerParam(value: string | null, fallback: number, minimum: number): number {
  if (value === null) return fallback;
  const parsed = Number(value);
  return Number.isSafeInteger(parsed) && parsed >= minimum ? parsed : fallback;
}

const params = new URLSearchParams(location.search);
const seed = integerParam(params.get('seed'), DEFAULT_SEED, 0);
const speed = integerParam(params.get('speed'), 1, 1);

const session = new SimSession(cp1Content, seed, { speed });
const app = createApp(root, session, cp1Content);
app.start();

if (import.meta.hot) {
  import.meta.hot.dispose(() => app.destroy());
}
