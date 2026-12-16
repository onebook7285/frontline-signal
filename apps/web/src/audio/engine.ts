import type { PlayerView } from '@frontline-signal/sim';
import type { CommandFeedback, PlayerSide } from '../game/types';
import { createCueTracker, snapshotOf, type SoundCue } from './cues';

export type AudioChannel = 'master' | 'sfx' | 'music';

export interface AudioUpdate {
  readonly view: PlayerView<PlayerSide>;
  readonly feedback: CommandFeedback | null;
  readonly paused: boolean;
}

export interface AudioEngine {
  update(input: AudioUpdate): void;
  toggle(channel: AudioChannel): boolean;
  enabled(channel: AudioChannel): boolean;
  /** e2e 錄音用：把 master 輸出接到 MediaStream；正式頁面不會呼叫。 */
  createRecordingStream(): MediaStream | null;
  dispose(): void;
}

const COMBAT_LAYER_SECONDS = 4;
const MUSIC_PAUSED_GAIN = 0.32;

type AudioContextConstructor = new () => AudioContext;

function audioContextConstructor(): AudioContextConstructor | null {
  if (typeof window === 'undefined') return null;
  const candidate =
    window.AudioContext ??
    (window as unknown as { webkitAudioContext?: AudioContextConstructor }).webkitAudioContext;
  return candidate ?? null;
}

/**
 * Web Audio 程式合成引擎。第一次 pointerdown 才建立 AudioContext（iPad Safari
 * 的解鎖要求）；所有聲音都來自 Oscillator／Noise buffer，沒有音檔素材。
 */
export function createAudioEngine(): AudioEngine {
  const enabled: Record<AudioChannel, boolean> = {
    master: true,
    sfx: true,
    music: true,
  };
  const tracker = createCueTracker();
  let context: AudioContext | null = null;
  let masterGain: GainNode | null = null;
  let sfxGain: GainNode | null = null;
  let musicGain: GainNode | null = null;
  let combatGain: GainNode | null = null;
  let combatUntil = 0;
  let voiceCount = 0;
  let musicTimer: ReturnType<typeof setInterval> | null = null;
  let paused = false;
  let hidden = typeof document !== 'undefined' ? document.hidden : false;
  let unavailable = false;

  function setDataset(name: string, value: string): void {
    if (typeof document !== 'undefined') {
      document.documentElement.dataset[name] = value;
    }
  }

  function refreshGains(): void {
    if (!context) return;
    const now = context.currentTime;
    masterGain?.gain.setTargetAtTime(enabled.master && !hidden ? 1 : 0, now, 0.02);
    sfxGain?.gain.setTargetAtTime(enabled.sfx ? 1 : 0, now, 0.02);
    const musicLevel = enabled.music ? (paused ? MUSIC_PAUSED_GAIN : 1) : 0;
    musicGain?.gain.setTargetAtTime(musicLevel, now, 0.05);
    setDataset('audioMaster', enabled.master ? 'on' : 'off');
    setDataset('audioSfx', enabled.sfx ? 'on' : 'off');
    setDataset('audioMusic', enabled.music ? 'on' : 'off');
    setDataset('audioHidden', hidden ? 'true' : 'false');
  }

  function noiseSource(ctx: AudioContext, seconds: number): AudioBufferSourceNode {
    const frames = Math.max(1, Math.floor(ctx.sampleRate * seconds));
    const buffer = ctx.createBuffer(1, frames, ctx.sampleRate);
    const data = buffer.getChannelData(0);
    for (let index = 0; index < frames; index += 1) {
      data[index] = Math.random() * 2 - 1;
    }
    const source = ctx.createBufferSource();
    source.buffer = buffer;
    return source;
  }

  function tone(
    ctx: AudioContext,
    destination: AudioNode,
    options: {
      readonly frequency: number;
      readonly endFrequency?: number;
      readonly start: number;
      readonly duration: number;
      readonly type?: OscillatorType;
      readonly gain: number;
    },
  ): void {
    const oscillator = ctx.createOscillator();
    const gain = ctx.createGain();
    oscillator.type = options.type ?? 'sine';
    oscillator.frequency.setValueAtTime(options.frequency, options.start);
    if (options.endFrequency !== undefined) {
      oscillator.frequency.exponentialRampToValueAtTime(
        options.endFrequency,
        options.start + options.duration,
      );
    }
    const end = options.start + options.duration;
    gain.gain.setValueAtTime(0.0001, options.start);
    gain.gain.linearRampToValueAtTime(options.gain, options.start + 0.012);
    gain.gain.exponentialRampToValueAtTime(0.0001, end);
    oscillator.connect(gain).connect(destination);
    oscillator.start(options.start);
    oscillator.stop(end + 0.02);
  }

  function burst(
    ctx: AudioContext,
    destination: AudioNode,
    start: number,
    duration: number,
    gainValue: number,
    filterFrequency: number,
  ): void {
    const source = noiseSource(ctx, duration + 0.02);
    const filter = ctx.createBiquadFilter();
    filter.type = 'lowpass';
    filter.frequency.setValueAtTime(filterFrequency, start);
    const gain = ctx.createGain();
    gain.gain.setValueAtTime(gainValue, start);
    gain.gain.exponentialRampToValueAtTime(0.0001, start + duration);
    source.connect(filter).connect(gain).connect(destination);
    source.start(start);
    source.stop(start + duration + 0.02);
  }

  function startBackground(ctx: AudioContext): void {
    if (!musicGain || !masterGain) return;
    const drone = ctx.createGain();
    drone.gain.value = 0.045;
    drone.connect(musicGain);
    for (const [frequency, gainValue] of [
      [55, 0.45],
      [82.5, 0.28],
      [110, 0.12],
    ] as const) {
      const oscillator = ctx.createOscillator();
      const gain = ctx.createGain();
      oscillator.type = 'triangle';
      oscillator.frequency.value = frequency;
      gain.gain.value = gainValue;
      oscillator.connect(gain).connect(drone);
      oscillator.start();
    }

    combatGain = ctx.createGain();
    combatGain.gain.value = 0;
    combatGain.connect(musicGain);
    const combatNoise = noiseSource(ctx, 2);
    const combatFilter = ctx.createBiquadFilter();
    combatFilter.type = 'lowpass';
    combatFilter.frequency.value = 420;
    const combatNoiseGain = ctx.createGain();
    combatNoiseGain.gain.value = 0.35;
    combatNoise.loop = true;
    combatNoise.connect(combatFilter).connect(combatNoiseGain).connect(combatGain);
    combatNoise.start();

    musicTimer = setInterval(() => {
      if (!context || !combatGain) return;
      const active = context.currentTime < combatUntil;
      combatGain.gain.setTargetAtTime(active ? 0.22 : 0, context.currentTime, 0.25);
    }, 250);
  }

  function playCue(cue: SoundCue): void {
    if (!context || !sfxGain || !enabled.master || !enabled.sfx || hidden) return;
    const ctx = context;
    const out = sfxGain;
    const now = ctx.currentTime + 0.01;
    voiceCount += 1;
    setDataset('audioVoices', String(voiceCount));
    switch (cue) {
      case 'command':
        tone(ctx, out, { frequency: 880, start: now, duration: 0.06, gain: 0.05 });
        tone(ctx, out, {
          frequency: 1320,
          start: now + 0.08,
          duration: 0.05,
          gain: 0.04,
        });
        break;
      case 'production':
        tone(ctx, out, {
          frequency: 440,
          endFrequency: 660,
          start: now,
          duration: 0.12,
          type: 'triangle',
          gain: 0.055,
        });
        break;
      case 'combat':
        burst(ctx, out, now, 0.16, 0.08, 700);
        tone(ctx, out, {
          frequency: 90,
          endFrequency: 45,
          start: now,
          duration: 0.15,
          type: 'sine',
          gain: 0.05,
        });
        combatUntil = ctx.currentTime + COMBAT_LAYER_SECONDS;
        break;
      case 'unitDestroyed':
        burst(ctx, out, now, 0.35, 0.12, 380);
        tone(ctx, out, {
          frequency: 110,
          endFrequency: 35,
          start: now,
          duration: 0.4,
          type: 'triangle',
          gain: 0.09,
        });
        break;
      case 'contact':
        burst(ctx, out, now, 0.07, 0.07, 2200);
        tone(ctx, out, {
          frequency: 1400,
          start: now + 0.08,
          duration: 0.045,
          type: 'square',
          gain: 0.035,
        });
        tone(ctx, out, {
          frequency: 1400,
          start: now + 0.16,
          duration: 0.045,
          type: 'square',
          gain: 0.035,
        });
        break;
      case 'scan':
        for (let index = 0; index < 3; index += 1) {
          tone(ctx, out, {
            frequency: 600,
            endFrequency: 1500,
            start: now + index * 0.1,
            duration: 0.09,
            gain: 0.04,
          });
        }
        break;
      case 'decoy': {
        const oscillator = ctx.createOscillator();
        const gain = ctx.createGain();
        oscillator.type = 'sawtooth';
        oscillator.frequency.setValueAtTime(700, now);
        oscillator.frequency.linearRampToValueAtTime(950, now + 0.08);
        oscillator.frequency.linearRampToValueAtTime(620, now + 0.2);
        gain.gain.setValueAtTime(0.0001, now);
        gain.gain.linearRampToValueAtTime(0.045, now + 0.01);
        gain.gain.exponentialRampToValueAtTime(0.0001, now + 0.25);
        oscillator.connect(gain).connect(out);
        oscillator.start(now);
        oscillator.stop(now + 0.26);
        burst(ctx, out, now, 0.12, 0.03, 1800);
        break;
      }
      case 'decoyExposed':
        tone(ctx, out, {
          frequency: 1200,
          start: now,
          duration: 0.11,
          type: 'square',
          gain: 0.04,
        });
        burst(ctx, out, now + 0.12, 0.04, 0.05, 3000);
        break;
      case 'victory':
        [523, 659, 784].forEach((frequency, index) =>
          tone(ctx, out, {
            frequency,
            start: now + index * 0.13,
            duration: 0.2,
            type: 'triangle',
            gain: 0.06,
          }),
        );
        break;
      case 'defeat':
        [392, 330, 262].forEach((frequency, index) =>
          tone(ctx, out, {
            frequency,
            start: now + index * 0.15,
            duration: 0.24,
            type: 'triangle',
            gain: 0.055,
          }),
        );
        break;
      case 'draw':
        [440, 440].forEach((frequency, index) =>
          tone(ctx, out, {
            frequency,
            start: now + index * 0.18,
            duration: 0.18,
            type: 'triangle',
            gain: 0.05,
          }),
        );
        break;
    }
  }

  function unlock(): void {
    if (unavailable) return;
    if (!context) {
      const Constructor = audioContextConstructor();
      if (!Constructor) {
        unavailable = true;
        return;
      }
      try {
        context = new Constructor();
      } catch {
        unavailable = true;
        return;
      }
      masterGain = context.createGain();
      sfxGain = context.createGain();
      musicGain = context.createGain();
      masterGain.connect(context.destination);
      sfxGain.connect(masterGain);
      musicGain.connect(masterGain);
      startBackground(context);
      setDataset('audioUnlocked', 'true');
      setDataset('audioContexts', '1');
      refreshGains();
    }
    void context.resume();
    refreshGains();
  }

  function onFirstPointer(): void {
    unlock();
  }

  function onVisibility(): void {
    hidden = document.hidden;
    refreshGains();
  }

  if (typeof document !== 'undefined') {
    document.addEventListener('pointerdown', onFirstPointer, { capture: true, once: true });
    document.addEventListener('visibilitychange', onVisibility);
    setDataset('audioMaster', 'on');
    setDataset('audioSfx', 'on');
    setDataset('audioMusic', 'on');
    setDataset('audioHidden', hidden ? 'true' : 'false');
    setDataset('audioUnlocked', 'false');
    setDataset('audioContexts', '0');
    setDataset('audioVoices', '0');
  }

  return {
    update(input) {
      paused = input.paused;
      const cues = tracker.update(snapshotOf(input.view), input.feedback);
      if (cues.includes('combat')) {
        combatUntil = context ? context.currentTime + COMBAT_LAYER_SECONDS : 0;
      }
      if (context) {
        refreshGains();
        for (const cue of cues) playCue(cue);
      }
    },
    toggle(channel) {
      enabled[channel] = !enabled[channel];
      refreshGains();
      return enabled[channel];
    },
    enabled(channel) {
      return enabled[channel];
    },
    createRecordingStream() {
      if (!context || !masterGain) return null;
      const destination = context.createMediaStreamDestination();
      masterGain.connect(destination);
      return destination.stream;
    },
    dispose() {
      if (typeof document !== 'undefined') {
        document.removeEventListener('pointerdown', onFirstPointer, { capture: true });
        document.removeEventListener('visibilitychange', onVisibility);
      }
      if (musicTimer !== null) {
        clearInterval(musicTimer);
        musicTimer = null;
      }
      if (context) {
        void context.close();
        context = null;
      }
    },
  };
}
