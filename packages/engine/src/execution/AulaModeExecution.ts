import {
  ColoredTeams,
  GameMode,
  MessageType,
  PlayerType,
  Team,
} from "@openfront/engine-api/game/GameTypes";
import {
  aulaHill,
  AulaHill,
  KOTH_TARGET,
} from "@openfront/engine-lib/game/AulaModes";
import { z } from "zod";
import { Execution, Game, Player } from "../game/Game";
import { execSnapshotType } from "../snapshot/ExecutionSnapshot";
import type { ExecRecord, SnapshotReader } from "../snapshot/SnapshotContext";

/**
 * AulaChat: los modos "capital" y "rey de la colina" (ver AulaModes.ts).
 * Va una vez por segundo (cada 10 ticks), como WinCheckExecution, y solo
 * existe si la partida tiene GameConfig.aulaMode.
 */
export class AulaModeExecution implements Execution {
  private active = true;
  private mg: Game | null = null;
  private hill: AulaHill | null = null;
  // capital: smallIDs de los que ya perdieron su capital
  private captured: number[] = [];
  // rey de la colina: puntos por bando y quién la controla ahora
  private points = new Map<string, number>();
  private holder: string | null = null;

  init(mg: Game, ticks: number) {
    this.mg = mg;
    if (mg.config().gameConfig().aulaMode === "koth") this.hill = aulaHill(mg);
  }

  tick(ticks: number) {
    if (ticks % 10 !== 0 || this.mg === null) return;
    if (this.mg.getWinner() !== null) {
      this.active = false;
      return;
    }
    const mode = this.mg.config().gameConfig().aulaMode;
    if (mode === "capital") this.checkCapitals();
    else if (mode === "koth") this.checkHill();
    else this.active = false;
  }

  private checkCapitals() {
    const mg = this.mg!;
    for (const p of mg.players()) {
      if (p.type() === PlayerType.Bot || !p.isAlive()) continue;
      if (this.captured.includes(p.smallID())) continue;
      const capital = p.spawnTile();
      if (capital === undefined) continue;
      const owner = mg.owner(capital);
      if (owner === p || !owner.isPlayer()) continue;
      // Han tomado su capital: el conquistador se queda con todo
      this.captured.push(p.smallID());
      const captor = owner as Player;
      for (const t of Array.from(p.tiles().values())) captor.conquer(t);
      mg.displayMessage(
        `👑 ${captor.displayName()} ha tomado la capital de ${p.displayName()} y se queda con todo su territorio`,
        MessageType.CONQUERED_PLAYER,
        null,
      );
    }
  }

  private sideOf(p: Player): string | null {
    if (p.type() === PlayerType.Bot) return null;
    const mg = this.mg!;
    if (mg.config().gameConfig().gameMode === GameMode.FFA)
      return `p:${p.id()}`;
    const t = p.team();
    return t === null || t === ColoredTeams.Bot ? null : `t:${t}`;
  }

  private sideName(side: string): string {
    const mg = this.mg!;
    if (side.startsWith("t:")) return `el equipo ${side.slice(2)}`;
    const id = side.slice(2);
    return mg.hasPlayer(id) ? mg.player(id).displayName() : id;
  }

  private checkHill() {
    const mg = this.mg!;
    const hill = this.hill;
    if (hill === null || hill.tiles.length === 0) {
      this.active = false;
      return;
    }
    const count = new Map<string, number>();
    for (const t of hill.tiles) {
      const o = mg.owner(t);
      if (!o.isPlayer()) continue;
      const s = this.sideOf(o as Player);
      if (s !== null) count.set(s, (count.get(s) ?? 0) + 1);
    }
    let best: string | null = null;
    for (const [s, n] of [...count.entries()].sort((a, b) =>
      a[0] < b[0] ? -1 : 1,
    )) {
      if (n * 2 > hill.tiles.length) best = s;
    }
    if (best !== this.holder) {
      this.holder = best;
      if (best !== null) {
        mg.displayMessage(
          `👑 ${this.sideName(best)} controla la colina (${this.points.get(best) ?? 0}/${KOTH_TARGET})`,
          MessageType.CHAT,
          null,
        );
      }
    }
    if (best === null) return;
    const pts = (this.points.get(best) ?? 0) + 1;
    this.points.set(best, pts);
    if (pts % 60 === 0 && pts < KOTH_TARGET) {
      mg.displayMessage(
        `👑 ${this.sideName(best)}: ${pts}/${KOTH_TARGET} puntos en la colina`,
        MessageType.CHAT,
        null,
      );
    }
    if (pts >= KOTH_TARGET) {
      const winner: Player | Team = best.startsWith("t:")
        ? (best.slice(2) as Team)
        : mg.player(best.slice(2));
      mg.setWinner(winner, mg.stats().stats());
      this.active = false;
    }
  }

  isActive(): boolean {
    return this.active;
  }

  activeDuringSpawnPhase(): boolean {
    return false;
  }

  snapshot(): ExecRecord {
    return AulaModeExecutionSnapshot.write({
      active: this.active,
      initialized: this.mg !== null,
      captured: [...this.captured],
      points: [...this.points.entries()],
      holder: this.holder,
    });
  }

  restoreSnapshot(s: AulaModeState, r: SnapshotReader): void {
    this.active = s.active;
    this.mg = s.initialized ? r.game : null;
    this.captured = [...s.captured];
    this.points = new Map(s.points);
    this.holder = s.holder;
    if (this.mg?.config().gameConfig().aulaMode === "koth") {
      this.hill = aulaHill(this.mg);
    }
  }
}

const AulaModeStateSchema = z.object({
  active: z.boolean(),
  initialized: z.boolean(),
  captured: z.array(z.number()),
  points: z.array(z.tuple([z.string(), z.number()])),
  holder: z.string().nullable(),
});
type AulaModeState = z.infer<typeof AulaModeStateSchema>;

export const AulaModeExecutionSnapshot = execSnapshotType({
  name: "AulaMode",
  version: 1,
  schema: AulaModeStateSchema,
  cls: () => AulaModeExecution,
});
