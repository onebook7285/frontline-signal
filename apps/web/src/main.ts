// 前端進入點：CP1-06 灰盒畫面。目前接 MockSession；模擬核心合併後換成同介面的 adapter。
import { cp1Content } from '@frontline-signal/content';
import { createApp } from './app';
import { MockSession } from './game/mock-session';
import './styles.css';

const root = document.querySelector<HTMLElement>('#app');
if (!root) throw new Error('找不到 #app');

const session = new MockSession(cp1Content);
const app = createApp(root, session, cp1Content);
app.start();

if (import.meta.hot) {
  import.meta.hot.dispose(() => app.destroy());
}
