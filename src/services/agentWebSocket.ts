/**
 * AutoTask AI Centralized WebSocket Manager
 * 
 * Provides a resilient singleton connection to /ws/agent with:
 * - Bounded buffer for semantic telemetry events (capped at MAX_TELEMETRY_EVENTS = 500)
 * - Exponential backoff reconnection
 * - Heartbeat ping/pong management
 * - Multi-subscriber event routing
 */

import { AgentStatus, SemanticEvent } from './agentApi';

export const MAX_TELEMETRY_EVENTS = 500;

export interface WebSocketEventMessage {
  type: string;
  data: any;
  timestamp?: string;
}

export type WebSocketListener = (message: WebSocketEventMessage) => void;
export type ConnectionStateListener = (connected: boolean) => void;

class AgentWebSocketManager {
  private socket: WebSocket | null = null;
  private listeners: Set<WebSocketListener> = new Set();
  private connectionListeners: Set<ConnectionStateListener> = new Set();
  private isConnected: boolean = false;
  private reconnectTimeout: any = null;
  private pingInterval: any = null;
  private reconnectAttempts: number = 0;
  private shouldReconnect: boolean = true;
  private semanticEventsBuffer: SemanticEvent[] = [];
  private currentStatus: AgentStatus | null = null;

  constructor() {
    // Initialized when connect() is called
  }

  public connect(): void {
    if (typeof window === 'undefined') return;
    if (this.socket && (this.socket.readyState === WebSocket.OPEN || this.socket.readyState === WebSocket.CONNECTING)) {
      return;
    }

    this.shouldReconnect = true;
    const protocol = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
    const host = window.location.host;
    const wsUrl = `${protocol}//${host}/ws/agent`;

    try {
      this.socket = new WebSocket(wsUrl);

      this.socket.onopen = () => {
        this.isConnected = true;
        this.reconnectAttempts = 0;
        this.notifyConnectionState(true);
        this.startHeartbeat();
      };

      this.socket.onmessage = (event: MessageEvent) => {
        try {
          const parsed = JSON.parse(event.data);
          if (parsed && typeof parsed === 'object') {
            const message: WebSocketEventMessage = {
              type: parsed.type || parsed.event || '',
              data: parsed.data !== undefined ? parsed.data : parsed,
              timestamp: parsed.timestamp || new Date().toISOString(),
            };

            this.handleInternalEvent(message);
            this.notifyListeners(message);
          }
        } catch (err) {
          console.error('[AgentWS] Parse error on message:', err);
        }
      };

      this.socket.onerror = (err: Event) => {
        console.warn('[AgentWS] WebSocket connection error:', err);
      };

      this.socket.onclose = () => {
        this.isConnected = false;
        this.stopHeartbeat();
        this.notifyConnectionState(false);
        this.socket = null;

        if (this.shouldReconnect) {
          this.scheduleReconnect();
        }
      };
    } catch (err) {
      console.error('[AgentWS] Socket creation error:', err);
      if (this.shouldReconnect) {
        this.scheduleReconnect();
      }
    }
  }

  private handleInternalEvent(message: WebSocketEventMessage): void {
    if (message.type === 'NEW_SEMANTIC_EVENT' && message.data) {
      this.semanticEventsBuffer.unshift(message.data);
      if (this.semanticEventsBuffer.length > MAX_TELEMETRY_EVENTS) {
        this.semanticEventsBuffer = this.semanticEventsBuffer.slice(0, MAX_TELEMETRY_EVENTS);
      }
    } else if (message.type === 'CONNECTION_ESTABLISHED' && message.data?.status) {
      this.currentStatus = message.data.status;
    } else if (message.type === 'AGENT_STATUS_CHANGED' && message.data) {
      if (this.currentStatus) {
        this.currentStatus = { ...this.currentStatus, ...message.data };
      }
    } else if (message.type === 'EMERGENCY_STOP_TRIGGERED') {
      if (this.currentStatus) {
        this.currentStatus = { ...this.currentStatus, emergency_stop: true, state: 'idle' };
      }
    }
  }

  private scheduleReconnect(): void {
    if (this.reconnectTimeout) {
      clearTimeout(this.reconnectTimeout);
    }
    const delay = Math.min(1000 * Math.pow(1.5, this.reconnectAttempts), 10000);
    this.reconnectAttempts++;
    this.reconnectTimeout = setTimeout(() => {
      if (this.shouldReconnect) {
        this.connect();
      }
    }, delay);
  }

  private startHeartbeat(): void {
    this.stopHeartbeat();
    this.pingInterval = setInterval(() => {
      if (this.socket && this.socket.readyState === WebSocket.OPEN) {
        try {
          this.socket.send(JSON.stringify({ type: 'PING', timestamp: Date.now() }));
        } catch {
          // ignore
        }
      }
    }, 15000);
  }

  private stopHeartbeat(): void {
    if (this.pingInterval) {
      clearInterval(this.pingInterval);
      this.pingInterval = null;
    }
  }

  public disconnect(): void {
    this.shouldReconnect = false;
    if (this.reconnectTimeout) {
      clearTimeout(this.reconnectTimeout);
      this.reconnectTimeout = null;
    }
    this.stopHeartbeat();
    if (this.socket) {
      this.socket.close();
      this.socket = null;
    }
    this.isConnected = false;
    this.notifyConnectionState(false);
  }

  public subscribe(listener: WebSocketListener): () => void {
    this.listeners.add(listener);
    // Ensure connection is active
    if (!this.isConnected && (!this.socket || this.socket.readyState === WebSocket.CLOSED)) {
      this.connect();
    }
    return () => {
      this.listeners.delete(listener);
    };
  }

  public onConnectionStateChange(listener: ConnectionStateListener): () => void {
    this.connectionListeners.add(listener);
    listener(this.isConnected);
    return () => {
      this.connectionListeners.delete(listener);
    };
  }

  private notifyListeners(message: WebSocketEventMessage): void {
    this.listeners.forEach((listener) => {
      try {
        listener(message);
      } catch (err) {
        console.error('[AgentWS] Listener callback error:', err);
      }
    });
  }

  private notifyConnectionState(connected: boolean): void {
    this.connectionListeners.forEach((listener) => {
      try {
        listener(connected);
      } catch (err) {
        console.error('[AgentWS] Connection listener callback error:', err);
      }
    });
  }

  public getConnected(): boolean {
    return this.isConnected;
  }

  public getEventsBuffer(): SemanticEvent[] {
    return [...this.semanticEventsBuffer];
  }

  public setEventsBuffer(events: SemanticEvent[]): void {
    this.semanticEventsBuffer = events.slice(0, MAX_TELEMETRY_EVENTS);
  }

  public send(message: any): boolean {
    if (this.socket && this.socket.readyState === WebSocket.OPEN) {
      this.socket.send(typeof message === 'string' ? message : JSON.stringify(message));
      return true;
    }
    return false;
  }
}

export const agentWebSocket = new AgentWebSocketManager();
