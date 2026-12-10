// 前端進入點。灰盒畫面由 CP1-06 實作；本檔目前只確認 Vite 建置管線可用。

const app = document.querySelector<HTMLDivElement>('#app');
if (app) {
  app.textContent = 'Frontline Signal — pre-alpha';
}
