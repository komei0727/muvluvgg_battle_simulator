import type { AttackDefinition } from "../../catalog/definitions/attack-definition.js";
import {
  attackReferences,
  type LocatedActionReference,
} from "../../catalog/definitions/attack-references.js";
import type { AttackKey } from "../../catalog/definitions/catalog-ids.js";
import type {
  EffectActionReference,
  EffectStepDefinition,
} from "../../catalog/definitions/effect-sequence.js";
import { collectEffectActionReferences } from "../../catalog/definitions/effect-step-walk.js";
import type { AttackId } from "../../shared/event-ids.js";
import { DomainValidationError } from "../../shared/errors.js";
import type { BattleUnitId } from "../../shared/ids.js";
import { selectInterceptedTarget } from "../combat/defensive-intervention-policy.js";
import type { BattleUnit } from "../model/battle-unit.js";
import type { PlannedAttack } from "../skill/planned-attack.js";

/** 開始した攻撃1回ぶんの記録。起点・種別は対象の確定時のまま持ち、実際の被弾者では書き換えない。 */
export interface AttackExecution {
  readonly attackId: AttackId;
  readonly definition: AttackDefinition;
  /** 元の攻撃ターゲット。選択結果が0体だった攻撃では`undefined`。 */
  readonly originUnitId: BattleUnitId | undefined;
  /**
   * この攻撃で引き寄せ・肩代わりの対象になる元の対象（1体、または空）。攻撃の開始時に決め、
   * 全参照・全ヒットで変えない。
   */
  readonly interceptedTargetUnitIds: ReadonlySet<BattleUnitId>;
}

/** 攻撃を開始する時点の盤面と、開始する参照の適用対象。 */
export interface AttackStart {
  readonly attackId: () => AttackId;
  readonly attacker: BattleUnit;
  readonly units: readonly BattleUnit[];
  readonly targetUnitIds: readonly BattleUnitId[];
}

/**
 * 効果列1回の解決で進行中の攻撃を、`attackKey`ごとに管理する。
 *
 * 攻撃の完了は「まだ実行され得るDAMAGE参照が残っていないこと」で決まる。参照は、最後の適用の
 * 終了・stepのスキップ・別分岐の確定で処理済みになり、条件や抽選を先に評価して早めることはない。
 */
export class AttackExecutionTracker {
  private readonly attacks: ReadonlyMap<AttackKey, PlannedAttack>;
  private readonly located: ReadonlyMap<AttackKey, readonly LocatedActionReference[]>;
  private readonly unsettled = new Map<AttackKey, Set<EffectActionReference>>();
  /** 開始順。完了した攻撃は取り除く。 */
  private readonly running = new Map<AttackKey, AttackExecution>();

  /** `attacks`は遅れて評価する束縛の確定で追記されるため、写しを取らずに参照する。 */
  constructor(
    steps: readonly EffectStepDefinition[],
    attacks: ReadonlyMap<AttackKey, PlannedAttack>,
  ) {
    this.attacks = attacks;
    this.located = attackReferences(steps);
    for (const [attackKey, references] of this.located) {
      this.unsettled.set(attackKey, new Set(references.map(({ reference }) => reference)));
    }
  }

  /** `reference`が属する進行中の攻撃。 */
  current(reference: EffectActionReference): AttackExecution | undefined {
    return reference.attackKey === undefined ? undefined : this.running.get(reference.attackKey);
  }

  /** `reference`が属する進行中の攻撃。まだ始まっていなければここで開始する。 */
  begin(reference: EffectActionReference, start: AttackStart): AttackExecution | undefined {
    const { attackKey } = reference;
    const planned = attackKey === undefined ? undefined : this.attacks.get(attackKey);
    if (attackKey === undefined || planned === undefined) {
      return undefined;
    }
    const current = this.running.get(attackKey);
    if (current !== undefined) {
      return current;
    }
    if (planned.origin.status === "PENDING") {
      throw new DomainValidationError(
        "attacks",
        `attack "${attackKey}" started before its origin was confirmed`,
      );
    }
    const originUnitId =
      planned.origin.status === "RESOLVED" ? planned.origin.battleUnitId : undefined;
    const intercepted = selectInterceptedTarget(
      start.attacker,
      planned.definition.attackType === "RANGE"
        ? {
            kind: "RANGE",
            targetUnitIds: this.remainingTargets(attackKey, planned, reference, start),
          }
        : { kind: "ORIGIN", targetUnitId: originUnitId },
      start.units,
    );
    const execution: AttackExecution = {
      attackId: start.attackId(),
      definition: planned.definition,
      originUnitId,
      interceptedTargetUnitIds: new Set(intercepted === undefined ? [] : [intercepted]),
    };
    this.running.set(attackKey, execution);
    return execution;
  }

  /** 開始する参照の適用対象と、まだ実行され得る同じ攻撃の参照が選んだ対象。 */
  private remainingTargets(
    attackKey: AttackKey,
    planned: PlannedAttack,
    starting: EffectActionReference,
    start: AttackStart,
  ): ReadonlySet<BattleUnitId> {
    const targets = new Set(start.targetUnitIds);
    this.located.get(attackKey)?.forEach(({ reference }, index) => {
      if (reference === starting || this.unsettled.get(attackKey)?.has(reference) !== true) {
        return;
      }
      for (const unit of planned.references[index]?.selection?.units ?? []) {
        targets.add(unit.battleUnitId);
      }
    });
    return targets;
  }

  /** 参照を処理済みにし、これで完了した攻撃を開始順に返す。完了した攻撃の記録は手放す。 */
  settle(references: Iterable<EffectActionReference>): readonly AttackExecution[] {
    for (const reference of references) {
      if (reference.attackKey !== undefined) {
        this.unsettled.get(reference.attackKey)?.delete(reference);
      }
    }
    return this.release((attackKey) => (this.unsettled.get(attackKey)?.size ?? 0) === 0);
  }

  /** `steps`の中の全参照を処理済みにする（スキップしたstep・選ばれなかった分岐・終わったstep）。 */
  settleSteps(steps: readonly EffectStepDefinition[]): readonly AttackExecution[] {
    return this.located.size === 0 ? [] : this.settle(collectEffectActionReferences(steps));
  }

  /** 繰り返しの各回は独立した攻撃のため、次の回の始めに中の参照を未処理へ戻す。 */
  reopen(steps: readonly EffectStepDefinition[]): void {
    if (this.located.size === 0) {
      return;
    }
    for (const reference of collectEffectActionReferences(steps)) {
      if (reference.attackKey !== undefined) {
        this.unsettled.get(reference.attackKey)?.add(reference);
      }
    }
  }

  /** 中断時に、開始済みで未完了の攻撃を開始順に閉じて返す。 */
  interrupt(): readonly AttackExecution[] {
    return this.release(() => true);
  }

  private release(finished: (attackKey: AttackKey) => boolean): readonly AttackExecution[] {
    const released: AttackExecution[] = [];
    for (const [attackKey, execution] of this.running) {
      if (finished(attackKey)) {
        this.running.delete(attackKey);
        released.push(execution);
      }
    }
    return released;
  }
}
