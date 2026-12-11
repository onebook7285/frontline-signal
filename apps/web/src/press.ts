// 按鈕的 Pointer Events 約定：pointerdown 必須落在同一顆按鈕上，pointerup 才算按下。
// 這可避免從按鈕外拖進來放開時誤觸，也避免滑動手勢被當成點擊。

const DRAG_THRESHOLD = 12;

export function bindPress(element: HTMLButtonElement, handler: () => void): void {
  let pressedPointer: number | null = null;
  let startX = 0;
  let startY = 0;

  element.addEventListener('pointerdown', (event) => {
    if (element.disabled) return;
    if (event.pointerType === 'mouse' && event.button !== 0) return;
    pressedPointer = event.pointerId;
    startX = event.clientX;
    startY = event.clientY;
  });

  element.addEventListener('pointercancel', () => {
    pressedPointer = null;
  });

  // 按下後滑出按鈕就取消；避免回到按鈕上放開時被當成點擊。
  element.addEventListener('pointerleave', () => {
    pressedPointer = null;
  });

  element.addEventListener('pointerup', (event) => {
    if (pressedPointer !== event.pointerId) return;
    pressedPointer = null;
    if (Math.hypot(event.clientX - startX, event.clientY - startY) > DRAG_THRESHOLD) return;
    handler();
  });
}
