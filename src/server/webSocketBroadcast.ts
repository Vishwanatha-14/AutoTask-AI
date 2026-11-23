import { WebSocket } from 'ws';

export function broadcastWebSocketEvent(
  clients: Iterable<WebSocket>,
  type: string,
  data: unknown
): void {
  const payload = JSON.stringify({ type, data, timestamp: new Date().toISOString() });
  for (const client of clients) {
    if (client.readyState === WebSocket.OPEN) {
      client.send(payload);
    }
  }
}