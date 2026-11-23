import assert from 'node:assert/strict';
import { WebSocket, WebSocketServer } from 'ws';
import { broadcastWebSocketEvent } from '../src/server/webSocketBroadcast';

async function main(): Promise<void> {
  const server = new WebSocketServer({ host: '127.0.0.1', port: 0 });
  await new Promise<void>((resolve) => server.once('listening', resolve));

  const address = server.address();
  assert.ok(address && typeof address !== 'string');
  const client = new WebSocket(`ws://127.0.0.1:${address.port}`);

  try {
    await new Promise<void>((resolve, reject) => {
      client.once('open', resolve);
      client.once('error', reject);
    });

    const received = new Promise<any>((resolve, reject) => {
      client.once('message', (message) => {
        try {
          resolve(JSON.parse(message.toString()));
        } catch (error) {
          reject(error);
        }
      });
    });
    const event = { id: 'evt-test', application: 'notepad.exe', action_type: 'edit_file' };

    broadcastWebSocketEvent(server.clients, 'NEW_SEMANTIC_EVENT', event);

    const message = await received;
    assert.equal(message.type, 'NEW_SEMANTIC_EVENT');
    assert.deepEqual(message.data, event);
    assert.equal(typeof message.timestamp, 'string');
    console.log('WebSocket broadcast test passed.');
  } finally {
    client.terminate();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});