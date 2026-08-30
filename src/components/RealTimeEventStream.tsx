import React, { useState, useEffect } from 'react';
import { SemanticEvent, agentApi, connectAgentWebSocket, agentWebSocket } from '@/services/agentApi';
import { MAX_TELEMETRY_EVENTS } from '@/services/agentWebSocket';
import { Terminal, Shield, Activity, RefreshCw, Radio } from 'lucide-react';
import { motion, AnimatePresence } from 'motion/react';
import { cn } from '@/lib/utils';

export function RealTimeEventStream() {
  const [events, setEvents] = useState<SemanticEvent[]>(() => agentWebSocket.getEventsBuffer());
  const [wsLive, setWsLive] = useState(agentWebSocket.getConnected());

  useEffect(() => {
    // 1. Fetch initial semantic events if buffer is empty
    if (agentWebSocket.getEventsBuffer().length === 0) {
      agentApi.getSemanticEvents()
        .then((data) => {
          agentWebSocket.setEventsBuffer(data);
          setEvents(data.slice(0, MAX_TELEMETRY_EVENTS));
        })
        .catch(err => console.error('Failed to load semantic events:', err));
    }

    // 2. Connect WebSocket & handle incoming semantic events
    const unsubConn = agentWebSocket.onConnectionStateChange((connected) => {
      setWsLive(connected);
    });

    const unsubMsg = connectAgentWebSocket((msg) => {
      setWsLive(true);
      if (msg.type === 'NEW_SEMANTIC_EVENT' && msg.data) {
        setEvents(prev => [msg.data, ...prev].slice(0, MAX_TELEMETRY_EVENTS));
      }
    });

    return () => {
      unsubConn();
      unsubMsg();
    };
  }, []);

  return (
    <div className="space-y-6">
      <div className="flex items-center justify-between">
        <div>
          <h1 className="text-3xl font-black text-white tracking-tight uppercase">Real-Time Telemetry Stream</h1>
          <p className="text-xs text-text-dim mt-1">Live observation feed of normalized semantic desktop UI interactions.</p>
        </div>

        <div className="flex items-center gap-2 px-3 py-1.5 rounded-full bg-white/5 border border-white/10 text-xs text-text-dim font-mono">
          <Radio className={cn("w-3.5 h-3.5", wsLive ? "text-green-400 animate-pulse" : "text-zinc-500")} />
          <span>{wsLive ? "WEBSOCKET STREAM ACTIVE" : "POLLING REPOSITORY"}</span>
        </div>
      </div>

      <div className="p-6 glass-panel rounded-[2rem] border border-white/10 bg-black/40 font-mono space-y-4">
        <div className="flex items-center justify-between border-b border-white/10 pb-4 text-xs font-bold text-zinc-400">
          <span>TIMESTAMP / APPLICATION</span>
          <span>SEMANTIC ACTION</span>
          <span>TARGET CONTROL / CONTEXT</span>
          <span>SENSITIVITY</span>
        </div>

        <div className="space-y-2 max-h-[600px] overflow-y-auto pr-2 custom-scrollbar">
          <AnimatePresence initial={false}>
            {events.map((evt) => (
              <motion.div
                key={evt.id || evt.event_id}
                initial={{ opacity: 0, x: -10 }}
                animate={{ opacity: 1, x: 0 }}
                exit={{ opacity: 0 }}
                className="p-3.5 rounded-xl bg-white/[0.02] border border-white/5 hover:bg-white/[0.05] transition-colors grid grid-cols-1 md:grid-cols-4 gap-2 items-center text-xs"
              >
                {/* Timestamp & App */}
                <div className="space-y-0.5">
                  <span className="text-[10px] text-zinc-500 block">{evt.timestamp?.slice(11, 19)}</span>
                  <span className="text-white font-bold tracking-tight">{evt.application}</span>
                </div>

                {/* Action */}
                <div>
                  <span className="px-2.5 py-1 rounded-md bg-accent-blue/10 text-accent-blue border border-accent-blue/20 text-[10px] font-bold uppercase">
                    {evt.action_type}
                  </span>
                </div>

                {/* Target & Context */}
                <div className="truncate">
                  <span className="text-zinc-200 font-medium">{evt.element_name || evt.window_title}</span>
                  {evt.context?.entered_value && (
                    <span className="block text-[10px] text-zinc-400 truncate">Value: {evt.context.entered_value}</span>
                  )}
                </div>

                {/* Sensitivity */}
                <div className="text-right">
                  <span className={cn(
                    "px-2 py-0.5 rounded text-[9px] font-bold uppercase border inline-block",
                    evt.sensitivity !== 'normal'
                      ? "bg-amber-500/20 text-amber-400 border-amber-500/30"
                      : "bg-zinc-800 text-zinc-400 border-white/5"
                  )}>
                    {evt.sensitivity}
                  </span>
                </div>
              </motion.div>
            ))}
          </AnimatePresence>

          {events.length === 0 && (
            <div className="p-12 text-center text-zinc-500 text-xs font-mono uppercase">
              No semantic events recorded yet. Start observation in control panel.
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
