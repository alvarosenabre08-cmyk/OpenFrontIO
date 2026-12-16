import { PlayerType, UnitType } from "@openfront/engine-api/game/GameTypes";
import type { GameView, PlayerView } from "../../view";

/*
 * AulaChat: estadísticas para la pantalla final. Se calculan aquí, en el
 * navegador, mirando la partida en cada tick (no tocan la simulación).
 *  - gained / lost: casillas ganadas y perdidas (suma de lo que sube y baja).
 *  - troopsLost: tropas perdidas (aprox.: lo que baja el total de tropas
 *    propias, contando las que van en ataques y barcos).
 *  - wars: veces que empieza a atacar a un jugador al que no estaba atacando.
 *  - warTicks: tiempo con algún ataque contra o desde otro jugador.
 * Las tribus (bots) no salen en la tabla, pero atacarlas no cuenta como guerra.
 */

export interface AulaPlayerStats {
  name: string;
  color: string;
  team: string | null;
  human: boolean;
  gained: number;
  lost: number;
  troopsLost: number;
  wars: number;
  warSeconds: number;
  peakTiles: number;
}

interface Rec extends AulaPlayerStats {
  prevTiles: number;
  prevTroops: number;
  targets: Set<number>;
}

export class AulaStatsTracker {
  private recs = new Map<number, Rec>();
  private lastTick = -1;

  update(game: GameView): void {
    if (game.inSpawnPhase()) return;
    const tick = game.ticks();
    if (tick === this.lastTick) return;
    const dt = this.lastTick < 0 ? 0 : Math.max(0, tick - this.lastTick);
    this.lastTick = tick;
    const secondsPerTick = 0.1; // 10 ticks por segundo

    for (const p of game.playerViews()) {
      if (!p.hasSpawned() || p.type() === PlayerType.Bot) continue;
      const tiles = p.numTilesOwned();
      const troops = totalTroops(p);
      let r = this.recs.get(p.smallID());
      if (r === undefined) {
        r = {
          name: p.displayName(),
          color: p.territoryColor().toHex(),
          team: p.team(),
          human: p.type() === PlayerType.Human,
          gained: 0,
          lost: 0,
          troopsLost: 0,
          wars: 0,
          warSeconds: 0,
          peakTiles: tiles,
          prevTiles: tiles,
          prevTroops: troops,
          targets: new Set(),
        };
        this.recs.set(p.smallID(), r);
        continue;
      }
      if (tiles > r.prevTiles) r.gained += tiles - r.prevTiles;
      else r.lost += r.prevTiles - tiles;
      r.prevTiles = tiles;
      r.peakTiles = Math.max(r.peakTiles, tiles);
      if (troops < r.prevTroops) r.troopsLost += r.prevTroops - troops;
      r.prevTroops = troops;
      if (!p.isAlive()) continue;

      // Guerras: objetivos (jugadores, no tribus) que ataca ahora
      const now = new Set<number>();
      for (const a of p.outgoingAttacks()) {
        if (isRealPlayer(game, a.targetID)) now.add(a.targetID);
      }
      for (const t of now) if (!r.targets.has(t)) r.wars++;
      r.targets = now;
      const defending = p
        .incomingAttacks()
        .some((a) => isRealPlayer(game, a.attackerID));
      if (now.size > 0 || defending) r.warSeconds += dt * secondsPerTick;
    }
  }

  results(): AulaPlayerStats[] {
    return [...this.recs.values()].map((r) => ({
      name: r.name,
      color: r.color,
      team: r.team,
      human: r.human,
      gained: r.gained,
      lost: r.lost,
      troopsLost: Math.round(r.troopsLost),
      wars: r.wars,
      warSeconds: Math.round(r.warSeconds),
      peakTiles: r.peakTiles,
    }));
  }
}

function totalTroops(p: PlayerView): number {
  let t = p.troops();
  for (const a of p.outgoingAttacks()) t += a.troops;
  for (const u of p.units(UnitType.TransportShip)) t += u.troops();
  return t;
}

function isRealPlayer(game: GameView, smallID: number): boolean {
  if (smallID === 0) return false;
  const p = game.playerBySmallID(smallID);
  return p.isPlayer() && p.type() !== PlayerType.Bot;
}

/* ---------------- pantalla final ---------------- */

const AWARDS: Array<{
  key: keyof AulaPlayerStats;
  icon: string;
  title: string;
  fmt: (v: number) => string;
}> = [
  {
    key: "gained",
    icon: "🗺️",
    title: "Más territorio conquistado",
    fmt: (v) => `${fmtNum(v)} casillas`,
  },
  {
    key: "lost",
    icon: "💔",
    title: "Más territorio perdido",
    fmt: (v) => `${fmtNum(v)} casillas`,
  },
  {
    key: "troopsLost",
    icon: "💀",
    title: "Más tropas perdidas",
    fmt: (v) => fmtNum(v),
  },
  {
    key: "wars",
    icon: "⚔️",
    title: "Más guerras declaradas",
    fmt: (v) => `${v}`,
  },
  {
    key: "warSeconds",
    icon: "⏱️",
    title: "Más tiempo en guerra",
    fmt: fmtTime,
  },
];

function fmtNum(v: number): string {
  if (v >= 1_000_000) return `${(v / 1_000_000).toFixed(1)}M`;
  if (v >= 10_000) return `${Math.round(v / 1000)}k`;
  return v.toLocaleString("es-ES");
}
function fmtTime(s: number): string {
  const m = Math.floor(s / 60);
  return `${m}:${String(s % 60).padStart(2, "0")}`;
}

/** Bloque HTML (DOM) con los premios y la tabla de jugadores. */
export function renderAulaStats(stats: AulaPlayerStats[]): HTMLElement {
  const box = document.createElement("div");
  box.className = "aula-stats";
  Object.assign(box.style, {
    margin: "12px 0",
    padding: "10px",
    borderRadius: "12px",
    background: "rgba(255,255,255,.05)",
    border: "1px solid rgba(255,255,255,.1)",
    font: "13px system-ui, sans-serif",
    color: "#fff",
  });
  const h = document.createElement("div");
  h.textContent = "📊 Resumen de la partida";
  Object.assign(h.style, {
    fontWeight: "700",
    fontSize: "15px",
    marginBottom: "8px",
  });
  box.appendChild(h);
  if (!stats.length) {
    box.append("Sin datos.");
    return box;
  }

  const grid = document.createElement("div");
  Object.assign(grid.style, {
    display: "grid",
    gridTemplateColumns: "repeat(auto-fit, minmax(170px, 1fr))",
    gap: "6px",
    marginBottom: "10px",
  });
  for (const a of AWARDS) {
    const best = [...stats].sort(
      (x, y) => (y[a.key] as number) - (x[a.key] as number),
    )[0];
    const v = best[a.key] as number;
    const card = document.createElement("div");
    Object.assign(card.style, {
      background: "rgba(0,0,0,.25)",
      borderRadius: "10px",
      padding: "6px 8px",
    });
    const t = document.createElement("div");
    t.textContent = `${a.icon} ${a.title}`;
    Object.assign(t.style, { opacity: ".75", fontSize: "12px" });
    const n = document.createElement("div");
    n.textContent = v > 0 ? best.name : "—";
    Object.assign(n.style, {
      fontWeight: "700",
      color: v > 0 ? best.color : "#fff",
    });
    const val = document.createElement("div");
    val.textContent = v > 0 ? a.fmt(v) : "";
    val.style.fontSize = "12px";
    card.append(t, n, val);
    grid.appendChild(card);
  }
  box.appendChild(grid);

  // Tabla: jugadores humanos (y naciones si no hay humanos suficientes)
  const rows = stats.filter((s) => s.human).sort((a, b) => b.gained - a.gained);
  if (rows.length) {
    const table = document.createElement("table");
    Object.assign(table.style, {
      width: "100%",
      borderCollapse: "collapse",
      fontSize: "12px",
    });
    const head = [
      "Jugador",
      "Ganado",
      "Perdido",
      "Tropas perdidas",
      "Guerras",
      "En guerra",
    ];
    const thead = document.createElement("tr");
    for (const c of head) {
      const th = document.createElement("th");
      th.textContent = c;
      Object.assign(th.style, {
        textAlign: "left",
        padding: "3px 4px",
        opacity: ".7",
        fontWeight: "600",
      });
      thead.appendChild(th);
    }
    table.appendChild(thead);
    for (const s of rows) {
      const tr = document.createElement("tr");
      const cells = [
        s.name,
        fmtNum(s.gained),
        fmtNum(s.lost),
        fmtNum(s.troopsLost),
        String(s.wars),
        fmtTime(s.warSeconds),
      ];
      cells.forEach((c, i) => {
        const td = document.createElement("td");
        td.textContent = c;
        Object.assign(td.style, {
          padding: "3px 4px",
          borderTop: "1px solid rgba(255,255,255,.08)",
          ...(i === 0 ? { color: s.color, fontWeight: "700" } : {}),
        });
        tr.appendChild(td);
      });
      table.appendChild(tr);
    }
    box.appendChild(table);
  }
  return box;
}
