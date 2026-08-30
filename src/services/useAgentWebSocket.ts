/**
 * React Hook for AutoTask AI WebSocket Telemetry Sync
 */

import { useState, useEffect, useRef } from 'react';
import { agentWebSocket, WebSocketEventMessage, WebSocketListener } from './agentWebSocket';

export function useAgentWebSocket(onMessage?: WebSocketListener) {
  const [wsConnected, setWsConnected] = useState<boolean>(agentWebSocket.getConnected());
  const [lastMessage, setLastMessage] = useState<WebSocketEventMessage | null>(null);
  const listenerRef = useRef<WebSocketListener | undefined>(onMessage);

  useEffect(() => {
    listenerRef.current = onMessage;
  }, [onMessage]);

  useEffect(() => {
    // 1. Subscribe to connection state
    const unsubConn = agentWebSocket.onConnectionStateChange((connected) => {
      setWsConnected(connected);
    });

    // 2. Subscribe to incoming messages
    const unsubMsg = agentWebSocket.subscribe((msg) => {
      setLastMessage(msg);
      if (listenerRef.current) {
        listenerRef.current(msg);
      }
    });

    // 3. Ensure connected
    agentWebSocket.connect();

    return () => {
      unsubConn();
      unsubMsg();
    };
  }, []);

  return {
    wsConnected,
    lastMessage,
    send: (data: any) => agentWebSocket.send(data),
  };
}
