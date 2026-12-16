import type { GameMap, TileRef } from "@openfront/engine-api/game/GameMap";

/*
 * AulaChat: modos de juego propios.
 *  - "capital": la casilla donde apareces es tu capital. Si un enemigo la
 *    conquista, se queda con todo tu territorio y quedas eliminado.
 *  - "koth" (rey de la colina): una zona en el centro del mapa. Cada segundo
 *    que tu equipo (o tú, sin equipos) tenga más de la mitad de la colina suma
 *    un punto. Gana el primero que llegue a KOTH_TARGET.
 * La colina se calcula igual en el motor y en el navegador (solo usa el mapa).
 */

export type AulaMode = "capital" | "koth";

/** Puntos (segundos controlando la colina) para ganar: 5 minutos. */
export const KOTH_TARGET = 300;

export interface AulaHill {
  center: TileRef;
  radius: number;
  tiles: TileRef[];
}

export function aulaHill(map: GameMap): AulaHill | null {
  const w = map.width();
  const h = map.height();
  const cx = Math.floor(w / 2);
  const cy = Math.floor(h / 2);
  // Casilla de tierra más cercana al centro, buscando en cuadrados crecientes
  let center: TileRef | null = null;
  const maxR = Math.max(w, h);
  for (let r = 0; r <= maxR && center === null; r++) {
    for (let dy = -r; dy <= r && center === null; dy++) {
      for (let dx = -r; dx <= r; dx++) {
        if (Math.abs(dx) !== r && Math.abs(dy) !== r) continue;
        const x = cx + dx;
        const y = cy + dy;
        if (!map.isValidCoord(x, y)) continue;
        const t = map.ref(x, y);
        if (map.isLand(t)) {
          center = t;
          break;
        }
      }
    }
  }
  if (center === null) return null;
  const radius = Math.min(
    25,
    Math.max(4, Math.round(Math.sqrt(map.numLandTiles()) / 15)),
  );
  const x0 = map.x(center);
  const y0 = map.y(center);
  const tiles: TileRef[] = [];
  for (let dy = -radius; dy <= radius; dy++) {
    for (let dx = -radius; dx <= radius; dx++) {
      if (dx * dx + dy * dy > radius * radius) continue;
      const x = x0 + dx;
      const y = y0 + dy;
      if (!map.isValidCoord(x, y)) continue;
      const t = map.ref(x, y);
      if (map.isLand(t)) tiles.push(t);
    }
  }
  return { center, radius, tiles };
}
