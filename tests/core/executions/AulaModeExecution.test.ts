import {
  GameMode,
  PlayerType,
  Team,
} from "@openfront/engine-api/game/GameTypes";
import { aulaHill, KOTH_TARGET } from "@openfront/engine-lib/game/AulaModes";
import { AulaModeExecution } from "@openfront/engine/execution/AulaModeExecution";
import { Game, Player } from "@openfront/engine/game/Game";
import { playerInfo, setup } from "../../util/Setup";

// Da a cada jugador `n` casillas de tierra seguidas, empezando donde lo dejó el anterior.
function giveLand(game: Game, players: Player[], n: number, skip = 0) {
  let i = 0;
  game.map().forEachTile((tile) => {
    if (!game.map().isLand(tile) || game.map().hasOwner(tile)) return;
    if (i < skip) {
      i++;
      return;
    }
    const k = Math.floor((i - skip) / n);
    if (k < players.length) players[k].conquer(tile);
    i++;
  });
}

describe("AulaModeExecution · capital", () => {
  async function setupCapital() {
    const game = await setup(
      "big_plains",
      { gameMode: GameMode.FFA, aulaMode: "capital" },
      [playerInfo("A", PlayerType.Human), playerInfo("B", PlayerType.Human)],
    );
    const a = game.player("A");
    const b = game.player("B");
    giveLand(game, [a, b], 20);
    // Capital de cada uno: su primera casilla
    a.setSpawnTile(Array.from(a.tiles().values())[0]);
    b.setSpawnTile(Array.from(b.tiles().values())[0]);
    const exec = new AulaModeExecution();
    exec.init(game, 0);
    return { game, a, b, exec };
  }

  test("si nadie toca tu capital no pasa nada", async () => {
    const { a, b, exec } = await setupCapital();
    exec.tick(10);
    expect(a.numTilesOwned()).toBe(20);
    expect(b.numTilesOwned()).toBe(20);
  });

  test("quien conquista tu capital se queda con todo tu territorio", async () => {
    const { a, b, exec } = await setupCapital();
    a.conquer(b.spawnTile()!);
    exec.tick(10);
    expect(b.numTilesOwned()).toBe(0);
    expect(a.numTilesOwned()).toBe(40);
  });

  test("perder una casilla que no es la capital no elimina", async () => {
    const { a, b, exec } = await setupCapital();
    const notCapital = Array.from(b.tiles().values()).find(
      (t) => t !== b.spawnTile(),
    )!;
    a.conquer(notCapital);
    exec.tick(10);
    expect(b.numTilesOwned()).toBe(19);
  });
});

describe("AulaModeExecution · rey de la colina", () => {
  test("la colina está en tierra y es la misma cada vez", async () => {
    const game = await setup("big_plains", {
      gameMode: GameMode.FFA,
      aulaMode: "koth",
    });
    const h1 = aulaHill(game.map())!;
    const h2 = aulaHill(game.map())!;
    expect(h1.tiles.length).toBeGreaterThan(10);
    expect(h1.center).toBe(h2.center);
    expect(h1.tiles.every((t) => game.map().isLand(t))).toBe(true);
  });

  test("quien controla la colina gana al llegar a la meta", async () => {
    const game = await setup(
      "big_plains",
      { gameMode: GameMode.FFA, aulaMode: "koth" },
      [playerInfo("A", PlayerType.Human), playerInfo("B", PlayerType.Human)],
    );
    const a = game.player("A");
    const b = game.player("B");
    giveLand(game, [b], 10);
    for (const t of aulaHill(game.map())!.tiles) a.conquer(t);
    const setWinner = vi.fn();
    game.setWinner = setWinner;
    const exec = new AulaModeExecution();
    exec.init(game, 0);
    for (let s = 1; s < KOTH_TARGET; s++) exec.tick(s * 10);
    expect(setWinner).not.toHaveBeenCalled();
    exec.tick(KOTH_TARGET * 10);
    expect(setWinner).toHaveBeenCalledWith(a, expect.anything());
  });

  test("en equipos gana el equipo, y sin mayoría nadie suma", async () => {
    const game = await setup(
      "big_plains",
      { gameMode: GameMode.Team, playerTeams: 2, aulaMode: "koth" },
      [
        playerInfo("P1", PlayerType.Human),
        playerInfo("P2", PlayerType.Human),
        playerInfo("P3", PlayerType.Human),
        playerInfo("P4", PlayerType.Human),
      ],
    );
    const players = ["P1", "P2", "P3", "P4"].map((id) => game.player(id));
    const team = players[0].team() as Team;
    const rival = players.find((p) => p.team() !== team)!;
    const hill = aulaHill(game.map())!.tiles;
    const setWinner = vi.fn();
    game.setWinner = setWinner;
    const exec = new AulaModeExecution();
    exec.init(game, 0);
    // Mitad y mitad (si sobra una casilla, se queda libre): nadie tiene más de la mitad
    const half = Math.floor(hill.length / 2);
    hill.slice(0, half).forEach((t) => players[0].conquer(t));
    hill.slice(half, half * 2).forEach((t) => rival.conquer(t));
    for (let s = 1; s <= KOTH_TARGET; s++) exec.tick(s * 10);
    expect(setWinner).not.toHaveBeenCalled();
    // Ahora toda para el equipo de P1
    for (const t of hill) players[0].conquer(t);
    for (let s = KOTH_TARGET + 1; s <= KOTH_TARGET * 2; s++) exec.tick(s * 10);
    expect(setWinner).toHaveBeenCalledWith(team, expect.anything());
  });
});
