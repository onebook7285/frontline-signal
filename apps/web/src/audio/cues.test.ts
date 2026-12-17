import { mockPlayerView } from '@frontline-signal/sim';
import { describe, expect, it } from 'vitest';
import type { CommandFeedback } from '../game/types';
import {
  AUDIO_CUES,
  COMBAT_THROTTLE_TICKS,
  createCueTracker,
  snapshotOf,
  type AudioSnapshot,
  type SoundCue,
} from './cues';

function snap(overrides: Partial<AudioSnapshot> = {}): AudioSnapshot {
  return {
    tick: 0,
    ownUnits: [],
    enemyUnits: [],
    contacts: [],
    ownDecoys: [],
    scans: [],
    structures: [],
    outcome: null,
    ...overrides,
  };
}

function feedback(commandId = 'A-1', kind: 'accepted' | 'rejected' = 'accepted'): CommandFeedback {
  return {
    kind,
    commandId,
    commandKind: 'move',
    reason: kind === 'rejected' ? 'onCooldown' : null,
    tick: 1,
  };
}

describe('事件→音效對應', () => {
  it('對應表涵蓋所有 cue，且沒有重複', () => {
    const ids = AUDIO_CUES.map((entry) => entry.id);
    expect(new Set(ids).size).toBe(ids.length);
    expect(ids).toContain('command');
    expect(ids).toContain('production');
    expect(ids).toContain('combat');
    expect(ids).toContain('unitDestroyed');
    expect(ids).toContain('contact');
    expect(ids).toContain('scan');
    expect(ids).toContain('decoy');
    expect(ids).toContain('decoyExposed');
    expect(ids).toContain('victory');
    expect(ids).toContain('defeat');
    expect(ids).toContain('draw');
  });

  it('第一次 update 只建立基準，不補播過去的事件', () => {
    const tracker = createCueTracker();
    expect(
      tracker.update(
        snap({
          ownUnits: [{ id: 1, hp: 100 }],
          contacts: [{ id: 'c1', scanVerdict: null }],
        }),
        null,
      ),
    ).toEqual([]);
  });

  it('己方 accepted 指令只出聲一次；rejected 不出聲', () => {
    const tracker = createCueTracker();
    tracker.update(snap(), null);
    expect(tracker.update(snap({ tick: 1 }), feedback('A-1'))).toEqual(['command']);
    expect(tracker.update(snap({ tick: 2 }), feedback('A-1'))).toEqual([]);
    expect(tracker.update(snap({ tick: 3 }), feedback('A-2', 'rejected'))).toEqual([]);
  });

  it('生產完成與我方單位擊毀', () => {
    const tracker = createCueTracker();
    tracker.update(snap({ ownUnits: [{ id: 1, hp: 100 }] }), null);
    expect(
      tracker.update(
        snap({
          tick: 1,
          ownUnits: [
            { id: 1, hp: 100 },
            { id: 2, hp: 100 },
          ],
        }),
        null,
      ),
    ).toEqual(['production']);
    expect(tracker.update(snap({ tick: 2, ownUnits: [{ id: 2, hp: 100 }] }), null)).toEqual([
      'unitDestroyed',
    ]);
  });

  it('交戰音在一個遊戲秒內最多一次', () => {
    const tracker = createCueTracker();
    tracker.update(snap({ tick: 0, ownUnits: [{ id: 1, hp: 100 }] }), null);
    expect(tracker.update(snap({ tick: 1, ownUnits: [{ id: 1, hp: 90 }] }), null)).toEqual([
      'combat',
    ]);
    expect(tracker.update(snap({ tick: 5, ownUnits: [{ id: 1, hp: 80 }] }), null)).toEqual([]);
    expect(
      tracker.update(
        snap({ tick: 1 + COMBAT_THROTTLE_TICKS, ownUnits: [{ id: 1, hp: 70 }] }),
        null,
      ),
    ).toEqual(['combat']);
  });

  it('只看得到的敵方 HP 下降與建築受損也會觸發交戰', () => {
    const tracker = createCueTracker();
    tracker.update(
      snap({
        tick: 0,
        enemyUnits: [{ id: 'm1', hp: 100 }],
        structures: [{ id: 's1', hpPercent: 100 }],
      }),
      null,
    );
    expect(
      tracker.update(
        snap({
          tick: 1,
          enemyUnits: [{ id: 'm1', hp: 70 }],
          structures: [{ id: 's1', hpPercent: 100 }],
        }),
        null,
      ),
    ).toEqual(['combat']);
    expect(
      tracker.update(
        snap({
          tick: 11,
          enemyUnits: [{ id: 'm1', hp: 70 }],
          structures: [{ id: 's1', hpPercent: 60 }],
        }),
        null,
      ),
    ).toEqual(['combat']);
  });

  it('新接觸、掃描、假接觸與識破', () => {
    const tracker = createCueTracker();
    tracker.update(snap(), null);
    expect(
      tracker.update(
        snap({
          tick: 1,
          contacts: [{ id: 'c1', scanVerdict: null }],
          scans: [{ zone: 'mid-l', endsAtTick: 100 }],
          ownDecoys: [{ id: 1 }],
        }),
        null,
      ),
    ).toEqual(['contact', 'scan', 'decoy']);

    expect(
      tracker.update(
        snap({
          tick: 2,
          contacts: [{ id: 'c1', scanVerdict: 'noEntity' }],
          scans: [{ zone: 'mid-l', endsAtTick: 100 }],
          ownDecoys: [{ id: 1 }],
        }),
        null,
      ),
    ).toEqual(['decoyExposed']);

    expect(
      tracker.update(
        snap({
          tick: 3,
          contacts: [{ id: 'c2', scanVerdict: 'noEntity' }],
          scans: [{ zone: 'mid-l', endsAtTick: 100 }],
          ownDecoys: [{ id: 1 }],
        }),
        null,
      ),
    ).toEqual(['decoyExposed']);
  });

  it('勝、負、平各對應一個 cue', () => {
    const cases: [AudioSnapshot['outcome'], SoundCue][] = [
      [{ winner: 'A' }, 'victory'],
      [{ winner: 'B' }, 'defeat'],
      [{ winner: null }, 'draw'],
    ];
    for (const [outcome, cue] of cases) {
      const tracker = createCueTracker();
      tracker.update(snap(), null);
      expect(tracker.update(snap({ tick: 1, outcome }), null)).toEqual([cue]);
    }
  });

  it('看不到的事件不出聲：敵方消失、誘餌到期、接觸未變都不播', () => {
    const tracker = createCueTracker();
    tracker.update(
      snap({
        tick: 0,
        enemyUnits: [{ id: 'm1', hp: 100 }],
        ownDecoys: [{ id: 1 }],
        contacts: [{ id: 'c1', scanVerdict: null }],
      }),
      null,
    );
    expect(
      tracker.update(
        snap({
          tick: 1,
          enemyUnits: [],
          ownDecoys: [],
          contacts: [{ id: 'c1', scanVerdict: null }],
        }),
        null,
      ),
    ).toEqual([]);
  });

  it('snapshotOf 只帶 PlayerView 的音效判定欄位', () => {
    const snapshot = snapshotOf(mockPlayerView);
    expect(snapshot.tick).toBe(mockPlayerView.tick);
    expect(snapshot.ownUnits.length).toBe(mockPlayerView.ownUnits.length);
    expect(snapshot.contacts).toEqual(
      mockPlayerView.contacts.map((contact) => ({
        id: contact.contactId,
        scanVerdict: contact.scanVerdict,
      })),
    );
    expect(snapshot.outcome).toBeNull();
  });
});
