import { Cell, PlayerType } from "@openfront/engine-api/game/GameTypes";
import {
  aulaHill,
  AulaHill,
  KOTH_TARGET,
} from "@openfront/engine-lib/game/AulaModes";
import { EventBus } from "@openfront/shared/EventBus";
import type {
  AulaMark,
  ServerAulaMessage,
} from "@openfront/shared/WireSchemas";
import type { Controller } from "../../Controller";
import { GoToPositionEvent, TransformHandler } from "../../TransformHandler";
import {
  SendAulaEvent,
  SendDonateGoldIntentEvent,
  SendDonateTroopsIntentEvent,
} from "../../Transport";
import type { GameView, PlayerView } from "../../view";
import { AulaMessageEvent } from "./AulaEvents";

/*
 * AulaChat: barra rápida abajo a la izquierda con
 *  - 📍 Marcadores en el mapa para tu equipo (botón o tecla V).
 *  - 💬 Chat de texto con pestañas General y Equipo (botón o tecla Enter).
 *  - 🤝 Compartir tropas y oro con tus compañeros en un clic.
 * El chat y los marcadores no pasan por la simulación: el servidor los reenvía
 * y aquí se filtra lo que es solo para tu equipo.
 */

const MARKS: Record<AulaMark, { icon: string; text: string; color: string }> = {
  attack: { icon: "⚔️", text: "¡Atacad aquí!", color: "#e5484d" },
  defend: { icon: "🛡️", text: "¡Defended aquí!", color: "#3b82f6" },
  help: { icon: "🆘", text: "¡Necesito ayuda!", color: "#f59e0b" },
  look: { icon: "👀", text: "Mirad aquí", color: "#a855f7" },
};
const MARK_ORDER: AulaMark[] = ["attack", "defend", "help", "look"];
const MARK_LIFE_MS = 15000;
const MAX_LINES = 80;

interface Line {
  scope: "all" | "team";
  name: string;
  color: string;
  text: string;
  tile?: number;
}
interface Marker {
  el: HTMLDivElement;
  x: number;
  y: number;
  until: number;
}

export class AulaHud implements Controller {
  private root: HTMLDivElement | null = null;
  private chatBox!: HTMLDivElement;
  private chatList!: HTMLDivElement;
  private chatInput!: HTMLInputElement;
  private markMenu!: HTMLDivElement;
  private shareBox!: HTMLDivElement;
  private toast!: HTMLDivElement;
  private tabBtns: Record<"all" | "team", HTMLButtonElement> = {} as never;
  private badge!: HTMLSpanElement;
  private markLayer!: HTMLDivElement;

  private tab: "all" | "team" = "team";
  private lines: Line[] = [];
  private unread = 0;
  private markers: Marker[] = [];
  private placing: AulaMark | null = null;
  private lastMark: AulaMark = "attack";
  private raf = 0;
  private unsub: Array<() => void> = [];
  // Modos AulaChat: la colina y las capitales en el mapa
  private hill: AulaHill | null = null;
  private hillEl: HTMLDivElement | null = null;
  private hillLabel: HTMLDivElement | null = null;
  private capitals = new Map<number, HTMLDivElement>();
  private kothPoints = new Map<string, number>();
  private kothLastTick = -1;

  constructor(
    private game: GameView,
    private eventBus: EventBus,
    private transform: TransformHandler,
    private inputEl: HTMLElement,
  ) {}

  init() {
    this.build();
    this.eventBus.on(AulaMessageEvent, this.onMessage);
    this.unsub.push(() => this.eventBus.off(AulaMessageEvent, this.onMessage));
    window.addEventListener("keydown", this.onKey);
    this.unsub.push(() => window.removeEventListener("keydown", this.onKey));
    // Captura: los clics en modo marcar no llegan al juego (no atacan).
    window.addEventListener("pointerdown", this.onPointer, true);
    this.unsub.push(() =>
      window.removeEventListener("pointerdown", this.onPointer, true),
    );
    const mode = this.game.config().gameConfig().aulaMode;
    if (mode === "koth") this.setupHill();
    const loop = () => {
      this.drawMarkers();
      this.drawModes();
      this.raf = requestAnimationFrame(loop);
    };
    this.raf = requestAnimationFrame(loop);
    return () => this.dispose();
  }

  dispose() {
    cancelAnimationFrame(this.raf);
    this.unsub.forEach((f) => f());
    this.unsub = [];
    this.root?.remove();
    this.markLayer?.remove();
    this.root = null;
  }

  private shareTick = 0;
  tick() {
    if (this.root === null) return;
    this.updateModes();
    if (++this.shareTick % 5 !== 0) return;
    // Sin compañeros no hay nada que compartir: se oculta el botón.
    const share =
      this.root.querySelector<HTMLButtonElement>("[data-aula=share]");
    if (share) share.style.display = this.teammates().length ? "" : "none";
    if (this.shareBox.style.display !== "none") this.renderShare();
  }

  getTickIntervalMs() {
    return 100;
  }

  /* ---------------- modos: colina y capitales ---------------- */

  private setupHill() {
    this.hill = aulaHill(this.game);
    if (this.hill === null) return;
    this.hillEl = document.createElement("div");
    Object.assign(this.hillEl.style, {
      position: "absolute",
      border: "3px dashed #facc15",
      borderRadius: "50%",
      background: "rgba(250,204,21,.12)",
      transform: "translate(-50%,-50%)",
      pointerEvents: "none",
    });
    this.hillLabel = document.createElement("div");
    Object.assign(this.hillLabel.style, {
      position: "absolute",
      transform: "translate(-50%,-100%)",
      font: "700 12px system-ui, sans-serif",
      color: "#fff",
      background: "rgba(0,0,0,.6)",
      borderRadius: "8px",
      padding: "2px 8px",
      whiteSpace: "nowrap",
      pointerEvents: "none",
    });
    this.markLayer.append(this.hillEl, this.hillLabel);
  }

  // Quién controla la colina, con la misma regla que el motor (más de la mitad)
  private hillHolder(): { key: string; name: string } | null {
    if (this.hill === null) return null;
    const count = new Map<string, { n: number; name: string }>();
    for (const t of this.hill.tiles) {
      const o = this.game.owner(t);
      if (!o.isPlayer()) continue;
      const p = o as PlayerView;
      if (p.type() === PlayerType.Bot) continue;
      const team = p.team();
      const key = team !== null ? `t:${team}` : `p:${p.id()}`;
      const name = team !== null ? `Equipo ${team}` : p.displayName();
      const c = count.get(key) ?? { n: 0, name };
      c.n++;
      count.set(key, c);
    }
    for (const [key, c] of count) {
      if (c.n * 2 > this.hill.tiles.length) return { key, name: c.name };
    }
    return null;
  }

  private updateModes() {
    if (this.hill !== null && this.hillLabel !== null) {
      const holder = this.hillHolder();
      // Puntos vistos desde aquí: 1 por segundo controlando, como el motor
      const tick = this.game.ticks();
      if (this.kothLastTick < 0) this.kothLastTick = tick;
      const steps = Math.floor(tick / 10) - Math.floor(this.kothLastTick / 10);
      this.kothLastTick = tick;
      if (holder && steps > 0 && !this.game.inSpawnPhase()) {
        this.kothPoints.set(
          holder.key,
          (this.kothPoints.get(holder.key) ?? 0) + steps,
        );
      }
      const pts = holder ? (this.kothPoints.get(holder.key) ?? 0) : 0;
      this.hillLabel.textContent = holder
        ? `⛰️ Colina: ${holder.name} (${Math.min(pts, KOTH_TARGET)}/${KOTH_TARGET})`
        : "⛰️ Colina: nadie la controla";
    }
    if (this.game.config().gameConfig().aulaMode === "capital") {
      const alive = new Set<number>();
      for (const p of this.game.playerViews()) {
        const cap = p.state.spawnTile;
        if (cap === undefined || !p.isAlive() || p.type() === PlayerType.Bot)
          continue;
        // Capital perdida: ya no es suya
        const o = this.game.owner(cap);
        if (!o.isPlayer() || (o as PlayerView) !== p) continue;
        alive.add(p.smallID());
        let el = this.capitals.get(p.smallID());
        if (el === undefined) {
          el = document.createElement("div");
          Object.assign(el.style, {
            position: "absolute",
            transform: "translate(-50%,-50%)",
            fontSize: p === this.me() ? "22px" : "16px",
            filter: "drop-shadow(0 1px 2px #000)",
            pointerEvents: "none",
          });
          el.textContent = "👑";
          el.title = `Capital de ${p.displayName()}`;
          el.dataset.x = String(this.game.x(cap));
          el.dataset.y = String(this.game.y(cap));
          this.markLayer.appendChild(el);
          this.capitals.set(p.smallID(), el);
        }
      }
      for (const [id, el] of this.capitals) {
        if (!alive.has(id)) {
          el.remove();
          this.capitals.delete(id);
        }
      }
    }
  }

  private drawModes() {
    if (this.hill !== null && this.hillEl && this.hillLabel) {
      const cx = this.game.x(this.hill.center) + 0.5;
      const cy = this.game.y(this.hill.center) + 0.5;
      const c = this.transform.worldToScreenCoordinates(new Cell(cx, cy));
      const e = this.transform.worldToScreenCoordinates(
        new Cell(cx + this.hill.radius, cy),
      );
      const r = Math.max(6, Math.abs(e.x - c.x));
      Object.assign(this.hillEl.style, {
        left: `${c.x}px`,
        top: `${c.y}px`,
        width: `${r * 2}px`,
        height: `${r * 2}px`,
      });
      this.hillLabel.style.left = `${c.x}px`;
      this.hillLabel.style.top = `${c.y - r - 4}px`;
    }
    for (const el of this.capitals.values()) {
      const p = this.transform.worldToScreenCoordinates(
        new Cell(Number(el.dataset.x) + 0.5, Number(el.dataset.y) + 0.5),
      );
      el.style.left = `${p.x}px`;
      el.style.top = `${p.y}px`;
    }
  }

  /* ---------------- quién es quién ---------------- */

  private me(): PlayerView | null {
    return this.game.myPlayer();
  }

  private isTeammate(p: PlayerView): boolean {
    const me = this.me();
    if (me === null) return false;
    if (p === me) return true;
    const t = me.team();
    return t !== null ? p.team() === t : me.isAlliedWith(p);
  }

  private teammates(): PlayerView[] {
    const me = this.me();
    if (me === null || !me.isAlive()) return [];
    return this.game
      .playerViews()
      .filter(
        (p) =>
          p !== me &&
          p.isAlive() &&
          p.type() === PlayerType.Human &&
          this.isTeammate(p),
      );
  }

  /* ---------------- interfaz ---------------- */

  private build() {
    const css = (el: HTMLElement, s: Partial<CSSStyleDeclaration>) =>
      Object.assign(el.style, s);
    const btn = (label: string, title: string, onClick: () => void) => {
      const b = document.createElement("button");
      b.type = "button";
      b.textContent = label;
      b.title = title;
      css(b, {
        background: "rgba(20,22,30,.85)",
        color: "#fff",
        border: "1px solid rgba(255,255,255,.18)",
        borderRadius: "10px",
        padding: "6px 10px",
        font: "600 14px system-ui, sans-serif",
        cursor: "pointer",
        position: "relative",
      });
      b.addEventListener("click", (e) => {
        e.stopPropagation();
        onClick();
      });
      return b;
    };
    const panel = () => {
      const d = document.createElement("div");
      css(d, {
        background: "rgba(16,18,26,.92)",
        color: "#fff",
        border: "1px solid rgba(255,255,255,.15)",
        borderRadius: "12px",
        padding: "8px",
        font: "13px system-ui, sans-serif",
        display: "none",
        boxShadow: "0 8px 24px rgba(0,0,0,.4)",
      });
      return d;
    };

    const root = document.createElement("div");
    css(root, {
      position: "fixed",
      left: "10px",
      bottom: "150px",
      zIndex: "9000",
      display: "flex",
      flexDirection: "column",
      gap: "6px",
      alignItems: "flex-start",
      pointerEvents: "auto",
    });

    // Menú de marcadores
    this.markMenu = panel();
    css(this.markMenu, { gap: "6px", flexWrap: "wrap", maxWidth: "260px" });
    for (const k of MARK_ORDER) {
      const b = btn(`${MARKS[k].icon} ${MARKS[k].text}`, "", () =>
        this.startPlacing(k),
      );
      css(b, { borderColor: MARKS[k].color });
      this.markMenu.appendChild(b);
    }

    // Chat
    this.chatBox = panel();
    css(this.chatBox, { width: "300px" });
    const tabs = document.createElement("div");
    css(tabs, { display: "flex", gap: "4px", marginBottom: "6px" });
    for (const t of ["team", "all"] as const) {
      const b = btn(t === "team" ? "👥 Equipo" : "🌍 General", "", () => {
        this.tab = t;
        this.renderChat();
      });
      css(b, { flex: "1", padding: "4px" });
      this.tabBtns[t] = b;
      tabs.appendChild(b);
    }
    this.chatList = document.createElement("div");
    css(this.chatList, {
      maxHeight: "180px",
      overflowY: "auto",
      display: "flex",
      flexDirection: "column",
      gap: "2px",
      marginBottom: "6px",
    });
    this.chatInput = document.createElement("input");
    this.chatInput.maxLength = 200;
    css(this.chatInput, {
      width: "100%",
      boxSizing: "border-box",
      background: "rgba(255,255,255,.08)",
      color: "#fff",
      border: "1px solid rgba(255,255,255,.2)",
      borderRadius: "8px",
      padding: "6px 8px",
      font: "13px system-ui, sans-serif",
    });
    this.chatInput.addEventListener("keydown", (e) => {
      e.stopPropagation();
      if (e.key === "Enter") {
        this.sendChat();
      } else if (e.key === "Escape") {
        this.chatInput.blur();
        this.toggle(this.chatBox, false);
      }
    });
    this.chatBox.append(tabs, this.chatList, this.chatInput);

    // Compartir
    this.shareBox = panel();
    css(this.shareBox, { width: "300px" });

    // Barra de botones
    const bar = document.createElement("div");
    css(bar, { display: "flex", gap: "6px" });
    bar.append(
      btn("📍", "Marcar en el mapa para tu equipo (V)", () =>
        this.toggle(this.markMenu),
      ),
      (() => {
        const b = btn("💬", "Chat de equipo y general (Enter)", () =>
          this.openChat(),
        );
        this.badge = document.createElement("span");
        css(this.badge, {
          position: "absolute",
          top: "-6px",
          right: "-6px",
          background: "#e5484d",
          borderRadius: "999px",
          fontSize: "11px",
          padding: "0 5px",
          display: "none",
        });
        b.appendChild(this.badge);
        return b;
      })(),
      (() => {
        const b = btn("🤝", "Compartir tropas y oro con tu equipo", () => {
          this.toggle(this.shareBox);
          this.renderShare();
        });
        b.dataset.aula = "share";
        return b;
      })(),
    );

    // Aviso flotante cuando llega un mensaje con el chat cerrado
    this.toast = document.createElement("div");
    css(this.toast, {
      background: "rgba(16,18,26,.85)",
      color: "#fff",
      borderRadius: "10px",
      padding: "6px 10px",
      font: "13px system-ui, sans-serif",
      maxWidth: "300px",
      display: "none",
    });

    root.append(this.toast, this.markMenu, this.chatBox, this.shareBox, bar);
    // Que los clics en la barra no lleguen al mapa
    for (const ev of ["pointerdown", "mousedown", "wheel", "contextmenu"]) {
      root.addEventListener(ev, (e) => e.stopPropagation());
    }
    document.body.appendChild(root);
    this.root = root;

    this.markLayer = document.createElement("div");
    css(this.markLayer, {
      position: "fixed",
      inset: "0",
      pointerEvents: "none",
      zIndex: "8999",
    });
    document.body.appendChild(this.markLayer);
    this.renderChat();
  }

  private toggle(el: HTMLElement, show?: boolean) {
    const open = show ?? el.style.display === "none";
    for (const p of [this.markMenu, this.chatBox, this.shareBox]) {
      if (p !== el) p.style.display = "none";
    }
    el.style.display = open
      ? el === this.markMenu
        ? "flex"
        : "block"
      : "none";
    if (el === this.chatBox && open) {
      this.unread = 0;
      this.renderBadge();
    }
  }

  private openChat() {
    const open = this.chatBox.style.display === "none";
    this.toggle(this.chatBox, open);
    if (open) setTimeout(() => this.chatInput.focus(), 0);
  }

  private onKey = (e: KeyboardEvent) => {
    const t = e.target as HTMLElement | null;
    if (
      t &&
      (t.tagName === "INPUT" || t.tagName === "TEXTAREA" || t.isContentEditable)
    )
      return;
    if (e.code === "KeyV" && !e.ctrlKey && !e.metaKey && !e.altKey) {
      // V: marcar con el último tipo usado; otra vez V cambia de tipo
      if (this.placing !== null) {
        const i = MARK_ORDER.indexOf(this.placing);
        this.startPlacing(MARK_ORDER[(i + 1) % MARK_ORDER.length]);
      } else {
        this.startPlacing(this.lastMark);
      }
    } else if (e.code === "Escape" && this.placing !== null) {
      this.stopPlacing();
    } else if (e.code === "Enter" && this.chatBox.style.display === "none") {
      e.preventDefault();
      this.openChat();
    }
  };

  /* ---------------- marcadores ---------------- */

  private startPlacing(k: AulaMark) {
    this.placing = k;
    this.lastMark = k;
    this.markMenu.style.display = "none";
    this.inputEl.style.cursor = "crosshair";
    this.showToast(
      `${MARKS[k].icon} Haz clic en el mapa para marcar · V cambia de tipo · Esc cancela`,
    );
  }

  private stopPlacing() {
    this.placing = null;
    this.inputEl.style.cursor = "";
    this.toast.style.display = "none";
  }

  private onPointer = (e: PointerEvent) => {
    if (this.placing === null) return;
    const target = e.target as Node | null;
    if (
      target === null ||
      !(target === this.inputEl || this.inputEl.contains(target))
    )
      return;
    e.preventDefault();
    e.stopImmediatePropagation();
    if (e.button !== 0) {
      this.stopPlacing();
      return;
    }
    const cell = this.transform.screenToWorldCoordinates(e.clientX, e.clientY);
    if (this.game.isValidCoord(cell.x, cell.y)) {
      const tile = this.game.ref(cell.x, cell.y);
      const me = this.me();
      // Sin equipo ni aliados el marcador va a todos
      const scope =
        me !== null && (me.team() !== null || me.allies().length > 0)
          ? "team"
          : "all";
      this.eventBus.emit(
        new SendAulaEvent(scope, undefined, tile, this.placing),
      );
    }
    this.stopPlacing();
  };

  private addMarker(tile: number, mark: AulaMark, name: string) {
    const x = this.game.x(tile);
    const y = this.game.y(tile);
    const m = MARKS[mark];
    const el = document.createElement("div");
    Object.assign(el.style, {
      position: "absolute",
      transform: "translate(-50%, -100%)",
      display: "flex",
      flexDirection: "column",
      alignItems: "center",
      font: "700 12px system-ui, sans-serif",
      color: "#fff",
      textShadow: "0 1px 3px #000",
      whiteSpace: "nowrap",
    } satisfies Partial<CSSStyleDeclaration>);
    el.innerHTML = `
      <div style="background:${m.color};border-radius:8px;padding:2px 6px;margin-bottom:2px"></div>
      <div style="font-size:26px;line-height:1">${m.icon}</div>
      <div style="width:18px;height:18px;border:3px solid ${m.color};border-radius:50%;margin-top:-4px;animation:aulaPing 1s ease-out infinite"></div>`;
    (el.firstElementChild as HTMLElement).textContent = `${name}: ${m.text}`;
    this.markLayer.appendChild(el);
    this.markers.push({ el, x, y, until: Date.now() + MARK_LIFE_MS });
    if (!document.getElementById("aula-ping-style")) {
      const st = document.createElement("style");
      st.id = "aula-ping-style";
      st.textContent =
        "@keyframes aulaPing{0%{transform:scale(.6);opacity:1}100%{transform:scale(2.2);opacity:0}}";
      document.head.appendChild(st);
    }
  }

  private drawMarkers() {
    if (!this.markers.length) return;
    const now = Date.now();
    this.markers = this.markers.filter((m) => {
      if (now > m.until) {
        m.el.remove();
        return false;
      }
      const p = this.transform.worldToScreenCoordinates(
        new Cell(m.x + 0.5, m.y + 0.5),
      );
      m.el.style.left = `${p.x}px`;
      m.el.style.top = `${p.y}px`;
      m.el.style.opacity =
        now > m.until - 2000 ? String((m.until - now) / 2000) : "1";
      return true;
    });
  }

  /* ---------------- chat ---------------- */

  private sendChat() {
    const text = this.chatInput.value.trim();
    if (!text) return;
    const me = this.me();
    const scope = this.tab === "team" && me !== null ? "team" : "all";
    this.eventBus.emit(new SendAulaEvent(scope, text));
    this.chatInput.value = "";
  }

  private onMessage = (ev: AulaMessageEvent) => {
    const msg: ServerAulaMessage = ev.message;
    const sender = this.game.playerByClientID(msg.from);
    if (msg.scope === "team") {
      // Lo de equipo solo lo ven los compañeros (y no los espectadores)
      if (sender === null || !this.isTeammate(sender)) return;
    }
    const name = sender?.displayName() ?? "Espectador";
    const color = sender ? sender.territoryColor().toHex() : "#aaa";
    if (msg.tile !== undefined && msg.mark !== undefined) {
      this.addMarker(msg.tile, msg.mark, name);
      this.pushLine({
        scope: msg.scope,
        name,
        color,
        text: `${MARKS[msg.mark].icon} ${MARKS[msg.mark].text} (clic para ir)`,
        tile: msg.tile,
      });
    }
    if (msg.text)
      this.pushLine({ scope: msg.scope, name, color, text: msg.text });
  };

  private pushLine(l: Line) {
    this.lines.push(l);
    if (this.lines.length > MAX_LINES) this.lines.shift();
    if (this.chatBox.style.display === "none") {
      this.unread++;
      this.renderBadge();
      this.showToast(
        `${l.scope === "team" ? "👥" : "🌍"} ${l.name}: ${l.text}`,
        5000,
      );
    }
    this.renderChat();
  }

  private renderBadge() {
    this.badge.textContent = String(this.unread);
    this.badge.style.display = this.unread ? "" : "none";
  }

  private toastTimer: ReturnType<typeof setTimeout> | null = null;
  private showToast(text: string, ms = 0) {
    this.toast.textContent = text;
    this.toast.style.display = "block";
    if (this.toastTimer) clearTimeout(this.toastTimer);
    this.toastTimer = ms
      ? setTimeout(() => {
          if (this.placing === null) this.toast.style.display = "none";
        }, ms)
      : null;
  }

  private renderChat() {
    for (const t of ["team", "all"] as const) {
      this.tabBtns[t].style.background =
        this.tab === t ? "rgba(88,101,242,.9)" : "rgba(20,22,30,.85)";
    }
    this.chatInput.placeholder =
      this.tab === "team" ? "Mensaje a tu equipo…" : "Mensaje a todos…";
    this.chatList.replaceChildren(
      ...this.lines
        .filter((l) => this.tab === "all" || l.scope === "team")
        .map((l) => {
          const row = document.createElement("div");
          const who = document.createElement("b");
          who.textContent = `${l.scope === "team" ? "👥 " : ""}${l.name}: `;
          who.style.color = l.color;
          const txt = document.createElement("span");
          txt.textContent = l.text;
          row.append(who, txt);
          if (l.tile !== undefined) {
            row.style.cursor = "pointer";
            const tile = l.tile;
            row.addEventListener("click", () =>
              this.eventBus.emit(
                new GoToPositionEvent(this.game.x(tile), this.game.y(tile)),
              ),
            );
          }
          return row;
        }),
    );
    this.chatList.scrollTop = this.chatList.scrollHeight;
  }

  /* ---------------- compartir ---------------- */

  private renderShare() {
    const me = this.me();
    const mates = this.teammates();
    this.shareBox.replaceChildren();
    const title = document.createElement("div");
    title.textContent = "🤝 Compartir con tu equipo";
    title.style.fontWeight = "700";
    title.style.marginBottom = "6px";
    this.shareBox.appendChild(title);
    if (me === null || mates.length === 0) {
      const p = document.createElement("div");
      p.textContent = "No tienes compañeros vivos.";
      this.shareBox.appendChild(p);
      return;
    }
    for (const mate of mates) {
      const row = document.createElement("div");
      Object.assign(row.style, {
        margin: "4px 0",
        display: "flex",
        flexWrap: "wrap",
        gap: "4px",
        alignItems: "center",
      });
      const name = document.createElement("b");
      name.textContent = mate.displayName();
      name.style.width = "100%";
      row.appendChild(name);
      const mk = (label: string, onClick: () => void) => {
        const b = document.createElement("button");
        b.type = "button";
        b.textContent = label;
        Object.assign(b.style, {
          background: "rgba(255,255,255,.1)",
          color: "#fff",
          border: "1px solid rgba(255,255,255,.2)",
          borderRadius: "8px",
          padding: "3px 8px",
          cursor: "pointer",
          font: "12px system-ui, sans-serif",
        });
        b.addEventListener("click", onClick);
        return b;
      };
      for (const pct of [0.25, 0.5]) {
        row.appendChild(
          mk(`🪖 ${pct * 100}% tropas`, () => {
            const troops = Math.floor(me.troops() * pct);
            if (troops > 0)
              this.eventBus.emit(new SendDonateTroopsIntentEvent(mate, troops));
          }),
        );
      }
      for (const pct of [0.25, 0.5]) {
        row.appendChild(
          mk(`💰 ${pct * 100}% oro`, () => {
            const gold = (me.gold() * BigInt(pct * 100)) / 100n;
            if (gold > 0n)
              this.eventBus.emit(new SendDonateGoldIntentEvent(mate, gold));
          }),
        );
      }
      this.shareBox.appendChild(row);
    }
  }
}
