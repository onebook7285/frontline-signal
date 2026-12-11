// 前端進入點：CP1-06 灰盒畫面，接 packages/sim 的真資料 GameLoop 與 B 方 AI。
import { cp1Content } from '@frontline-signal/content';
import { createApp } from './app';
import { DEFAULT_SEED, SimSession } from './game/sim-session';
import { integerParam, resolveSpeed } from './params';
import './styles.css';

const root = document.querySelector<HTMLElement>('#app');
if (!root) throw new Error('找不到 #app');

const params = new URLSearchParams(location.search);
const seed = integerParam(params.get('seed'), DEFAULT_SEED, 0);
// 只有 dev 與 e2e 建置接受 ?speed=；Pages 試玩版固定 1 倍。
const allowSpeed = import.meta.env.DEV || import.meta.env['VITE_E2E'] === '1';
const speed = resolveSpeed(params.get('speed'), allowSpeed);

const session = new SimSession(cp1Content, seed, { speed });
const app = createApp(root, session, cp1Content);
app.start();

if (import.meta.hot) {
  import.meta.hot.dispose(() => app.destroy());
}
