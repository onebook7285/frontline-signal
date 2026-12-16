import { bindPress } from '../press';
import type { AudioChannel, AudioEngine } from './engine';

const CHANNELS: readonly { channel: AudioChannel; label: string }[] = [
  { channel: 'master', label: '主音量' },
  { channel: 'sfx', label: '音效' },
  { channel: 'music', label: '音樂' },
];

function labelFor(label: string, enabled: boolean): string {
  return `${label}：${enabled ? '開' : '關'}`;
}

/** 說明面板內的音效設定；只存在記憶體，不寫 localStorage。 */
export function mountAudioSettings(container: HTMLElement, engine: AudioEngine): void {
  const section = document.createElement('section');
  section.className = 'howto-section';
  section.setAttribute('data-howto-section', 'audio');
  const heading = document.createElement('h3');
  heading.textContent = '音效設定';
  const note = document.createElement('p');
  note.className = 'muted';
  note.textContent = '第一次點擊後才會啟動音訊；設定不寫入瀏覽器。';
  const actions = document.createElement('div');
  actions.className = 'status-actions';

  for (const { channel, label } of CHANNELS) {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'ghost-action';
    button.setAttribute('data-audio-toggle', channel);
    button.setAttribute('aria-pressed', String(engine.enabled(channel)));
    button.textContent = labelFor(label, engine.enabled(channel));
    bindPress(button, () => {
      const enabled = engine.toggle(channel);
      button.setAttribute('aria-pressed', String(enabled));
      button.textContent = labelFor(label, enabled);
    });
    actions.append(button);
  }

  section.append(heading, note, actions);
  container.append(section);
}
