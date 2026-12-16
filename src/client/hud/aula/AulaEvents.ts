import type { GameEvent } from "@openfront/shared/EventBus";
import type { ServerAulaMessage } from "@openfront/shared/WireSchemas";

// AulaChat: un mensaje de chat o un marcador que el servidor ha reenviado.
export class AulaMessageEvent implements GameEvent {
  constructor(public readonly message: ServerAulaMessage) {}
}
