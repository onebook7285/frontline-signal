// 前端進入點：CP1-06 灰盒畫面，接 packages/sim 的真資料 GameLoop。
import { cp1Content } from '@frontline-signal/content';
import { createApp } from './app';
import { SimSession } from './game/sim-session';
import './styles.css';

const root = document.querySelector<HTMLElement>('#app');
if (!root) throw new Error('找不到 #app');

const session = new SimSession(cp1Content);
const app = createApp(root, session, cp1Content);
app.start();

if (import.meta.hot) {
  import.meta.hot.dispose(() => app.destroy());
}
