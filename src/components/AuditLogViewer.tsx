import React, { useState, useEffect } from 'react';
import { AuditLog, agentApi, connectAgentWebSocket } from '@/services/agentApi';
import { ShieldCheck, AlertOctagon, Info, AlertTriangle, RefreshCw } from 'lucide-react';
import { motion } from 'motion/react';
import { cn } from '@/lib/utils';

export function AuditLogViewer() {
  const [logs, setLogs] = useState<AuditLog[]>([]);
  const [loading, setLoading] = useState(false);

  const fetchAuditLogs = async () => {
    setLoading(true);
    try {
      const data = await agentApi.getAuditLogs();
      setLogs(data);
    } catch (err) {
      console.error('Failed to fetch audit logs:', err);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    fetchAuditLogs();

    const unsub = connectAgentWebSocket((msg) => {
      if (['AGENT_STATUS_CHANGED', 'EMERGENCY_STOP_TRIGGERED', 'WORKFLOW_APPROVED', 'WORKFLOW_REJECTED', 'WORKFLOW_DETECTED', 'EXECUTION_STARTED', 'EXECUTION_COMPLETED', 'EXECUTION_FAILED'].includes(msg.type)) {
        agentApi.getAuditLogs().then(setLogs).catch(console.warn);
      }
    });

    return unsub;
  }, []);

  return (
    <div className="space-y-6">
      <div className="flex items-center justify-between">
        <div>
          <h1 className="text-3xl font-black text-white tracking-tight uppercase">Security Audit Trail</h1>
          <p className="text-xs text-text-dim mt-1">Immutable audit logs of guardrail authorizations, emergency stops, and execution checks.</p>
        </div>

        <button
          onClick={fetchAuditLogs}
          disabled={loading}
          className="p-3 bg-white/5 text-zinc-300 hover:bg-white/10 rounded-2xl border border-white/10 transition-all"
        >
          <RefreshCw className={cn("w-4 h-4", loading && "animate-spin")} />
        </button>
      </div>

      <div className="p-6 glass-panel rounded-[2rem] border border-white/10 space-y-4">
        <div className="overflow-x-auto">
          <table className="w-full text-left text-xs font-mono">
            <thead>
              <tr className="border-b border-white/10 text-zinc-400 uppercase text-[10px] tracking-widest">
                <th className="pb-3">Timestamp</th>
                <th className="pb-3">Severity</th>
                <th className="pb-3">Event Type</th>
                <th className="pb-3">Actor</th>
                <th className="pb-3">Details</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-white/5">
              {logs.map((log) => (
                <tr key={log.id} className="hover:bg-white/[0.02] transition-colors">
                  <td className="py-3.5 text-zinc-500 whitespace-nowrap">{log.timestamp}</td>
                  <td className="py-3.5">
                    <span className={cn(
                      "px-2.5 py-0.5 rounded text-[9px] font-black uppercase tracking-wider border",
                      log.severity === 'critical' ? "bg-red-500/20 text-red-400 border-red-500/30" :
                      log.severity === 'warning' ? "bg-amber-500/20 text-amber-400 border-amber-500/30" :
                      "bg-blue-500/20 text-blue-400 border-blue-500/30"
                    )}>
                      {log.severity}
                    </span>
                  </td>
                  <td className="py-3.5 text-white font-bold">{log.event_type}</td>
                  <td className="py-3.5 text-zinc-400">{log.actor}</td>
                  <td className="py-3.5 text-zinc-300 max-w-md truncate">{log.details}</td>
                </tr>
              ))}
            </tbody>
          </table>

          {logs.length === 0 && (
            <div className="p-12 text-center text-zinc-500 text-xs font-mono uppercase">
              No audit logs recorded yet.
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
