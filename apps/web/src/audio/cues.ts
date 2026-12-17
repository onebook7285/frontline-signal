import type { PlayerView } from '@frontline-signal/sim';
import type { CommandFeedback, PlayerSide } from '../game/types';

/**
 * CP1-06d：事件→音效對應表。所有 cue 都只由己方 PlayerView 或己方
 * command feedback 推導，不讀事件流，因此不會用聲音洩漏看不到的資訊。
 */
export const AUDIO_CUES = [
  { id: 'command', event: '下令確認', visual: '狀態列的指令回饋文字' },
  { id: 'production', event: '生產完成', visual: '棋盤上出現新單位' },
  { id: 'combat', event: '交戰', visual: 'HP 條下降' },
  { id: 'unitDestroyed', event: '我方單位擊毀', visual: '棋子消失、結算統計' },
  { id: 'contact', event: '新接觸', visual: '問號＋規模的情報標記' },
  { id: 'scan', event: '掃描', visual: '掃描中的區域與倒數' },
  { id: 'decoy', event: '放置假接觸', visual: '我方誘餌標記' },
  { id: 'decoyExposed', event: '識破假接觸', visual: '接觸標記顯示「無實體」' },
  { id: 'victory', event: '勝利', visual: '結算頁勝利標題' },
  { id: 'defeat', event: '敗北', visual: '結算頁敗北標題' },
  { id: 'draw', event: '平局', visual: '結算頁平局標題' },
] as const;

export type SoundCue = (typeof AUDIO_CUES)[number]['id'];

/** 同一遊戲秒內最多一個交戰音；tick 10 Hz 時等於 10 ticks。 */
export const COMBAT_THROTTLE_TICKS = 10;

export interface AudioSnapshot {
  readonly tick: number;
  readonly ownUnits: readonly { readonly id: number; readonly hp: number }[];
  readonly enemyUnits: readonly { readonly id: string; readonly hp: number }[];
  readonly contacts: readonly {
    readonly id: string;
    readonly scanVerdict: 'noEntity' | null;
  }[];
  readonly ownDecoys: readonly { readonly id: number }[];
  readonly scans: readonly { readonly zone: string; readonly endsAtTick: number }[];
  readonly structures: readonly {
    readonly id: string;
    readonly hpPercent: number | null;
  }[];
  readonly outcome: { readonly winner: 'A' | 'B' | null } | null;
}

export function snapshotOf(view: PlayerView<PlayerSide>): AudioSnapshot {
  return {
    tick: view.tick,
    ownUnits: view.ownUnits.map((unit) => ({
      id: unit.entityId,
      hp: unit.hpTenths,
    })),
    enemyUnits: view.enemyUnits.map((unit) => ({
      id: unit.markerId,
      hp: unit.hpPercent,
    })),
    contacts: view.contacts.map((contact) => ({
      id: contact.contactId,
      scanVerdict: contact.scanVerdict,
    })),
    ownDecoys: view.ownDecoys.map((decoy) => ({ id: decoy.decoyId })),
    scans: view.intel.scan.active.map((scan) => ({
      zone: scan.zone,
      endsAtTick: scan.endsAtTick,
    })),
    structures: view.structures.map((structure) => ({
      id: structure.structureId,
      hpPercent: structure.hpPercent,
    })),
    outcome: view.outcome ? { winner: view.outcome.winner } : null,
  };
}

export interface CueTracker {
  update(snapshot: AudioSnapshot, feedback: CommandFeedback | null): SoundCue[];
}

export function createCueTracker(): CueTracker {
  let previous: AudioSnapshot | null = null;
  let lastFeedbackId: string | null = null;
  let lastCombatTick = Number.NEGATIVE_INFINITY;

  return {
    update(snapshot, feedback) {
      const cues: SoundCue[] = [];
      const before = previous;
      previous = snapshot;
      if (!before) return cues;

      if (feedback && feedback.kind === 'accepted' && feedback.commandId !== lastFeedbackId) {
        lastFeedbackId = feedback.commandId;
        cues.push('command');
      }

      const beforeOwn = new Map(before.ownUnits.map((unit) => [unit.id, unit]));
      const afterOwn = new Map(snapshot.ownUnits.map((unit) => [unit.id, unit]));
      if (snapshot.ownUnits.some((unit) => !beforeOwn.has(unit.id))) {
        cues.push('production');
      }
      const destroyed = before.ownUnits.some((unit) => !afterOwn.has(unit.id));
      if (destroyed) cues.push('unitDestroyed');

      const ownDamaged = before.ownUnits.some((unit) => {
        const next = afterOwn.get(unit.id);
        return next !== undefined && next.hp < unit.hp;
      });
      const beforeEnemy = new Map(before.enemyUnits.map((unit) => [unit.id, unit]));
      const enemyDamaged = snapshot.enemyUnits.some((unit) => {
        const old = beforeEnemy.get(unit.id);
        return old !== undefined && unit.hp < old.hp;
      });
      const beforeStructures = new Map(
        before.structures.map((structure) => [structure.id, structure]),
      );
      const structureDamaged = snapshot.structures.some((structure) => {
        const old = beforeStructures.get(structure.id);
        return (
          old !== undefined &&
          old.hpPercent !== null &&
          structure.hpPercent !== null &&
          structure.hpPercent < old.hpPercent
        );
      });

      if (
        !destroyed &&
        (ownDamaged || enemyDamaged || structureDamaged) &&
        snapshot.tick - lastCombatTick >= COMBAT_THROTTLE_TICKS
      ) {
        lastCombatTick = snapshot.tick;
        cues.push('combat');
      }

      const beforeContacts = new Map(before.contacts.map((contact) => [contact.id, contact]));
      let newContact = false;
      let exposed = false;
      for (const contact of snapshot.contacts) {
        const old = beforeContacts.get(contact.id);
        if (!old) {
          if (contact.scanVerdict === 'noEntity') exposed = true;
          else newContact = true;
        } else if (old.scanVerdict !== 'noEntity' && contact.scanVerdict === 'noEntity') {
          exposed = true;
        }
      }
      if (newContact) cues.push('contact');
      if (exposed) cues.push('decoyExposed');

      const beforeScans = new Set(before.scans.map((scan) => `${scan.zone}:${scan.endsAtTick}`));
      if (snapshot.scans.some((scan) => !beforeScans.has(`${scan.zone}:${scan.endsAtTick}`))) {
        cues.push('scan');
      }

      const beforeDecoys = new Set(before.ownDecoys.map((decoy) => decoy.id));
      if (snapshot.ownDecoys.some((decoy) => !beforeDecoys.has(decoy.id))) {
        cues.push('decoy');
      }

      if (before.outcome === null && snapshot.outcome !== null) {
        const winner = snapshot.outcome.winner;
        cues.push(winner === null ? 'draw' : winner === 'A' ? 'victory' : 'defeat');
      }

      return cues;
    },
  };
}
