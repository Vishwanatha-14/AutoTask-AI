import React from 'react';
import { AgentStatus, agentApi } from '@/services/agentApi';
import { Play, Pause, AlertOctagon, RotateCcw, Activity, ShieldCheck, Cpu, Database } from 'lucide-react';
import { motion } from 'motion/react';
import { cn } from '@/lib/utils';

interface AgentControlBarProps {
  status: AgentStatus;
  wsConnected: boolean;
  onRefresh: () => void;
}

export function AgentControlBar({ status, wsConnected, onRefresh }: AgentControlBarProps) {
  const handleToggleObservation = async () => {
    try {
      if (status.state === 'observing') {
        await agentApi.pauseObservation();
      } else {
        await agentApi.startObservation();
      }
      onRefresh();
    } catch (err) {
      console.error('Failed to toggle observation:', err);
    }
  };

  const handleEmergencyStop = async () => {
    try {
      await agentApi.emergencyStop();
      onRefresh();
    } catch (err) {
      console.error('Failed emergency stop:', err);
    }
  };

  const handleResetEmergencyStop = async () => {
    try {
      await agentApi.resetEmergencyStop();
      onRefresh();
    } catch (err) {
      console.error('Failed reset emergency stop:', err);
    }
  };

  return (
    <div className="p-6 glass-panel rounded-[2rem] border border-white/10 shadow-2xl space-y-6">
      <div className="flex flex-col lg:flex-row items-start lg:items-center justify-between gap-6">
        {/* Status Indicator */}
        <div className="flex items-center gap-4">
          <div className="relative">
            <div className={cn(
              "w-12 h-12 rounded-2xl flex items-center justify-center border transition-all duration-500",
              status.emergency_stop ? "bg-red-500/20 border-red-500/40 text-red-400" :
              status.state === 'observing' ? "bg-green-500/20 border-green-500/40 text-green-400" :
              status.state === 'executing' ? "bg-accent-blue/20 border-accent-blue/40 text-accent-blue animate-pulse" :
              "bg-zinc-800/80 border-white/10 text-zinc-400"
            )}>
              {status.emergency_stop ? <AlertOctagon className="w-6 h-6 animate-bounce" /> :
               status.state === 'executing' ? <Cpu className="w-6 h-6 animate-spin" /> :
               <Activity className="w-6 h-6" />}
            </div>
            <div className={cn(
              "w-3.5 h-3.5 rounded-full absolute -top-1 -right-1 border-2 border-bg-dark",
              wsConnected ? "bg-green-400 shadow-[0_0_8px_#34D399]" : "bg-zinc-600"
            )} title={wsConnected ? "WebSocket Live Streaming Active" : "WebSocket Disconnected"} />
          </div>

          <div>
            <div className="flex items-center gap-3">
              <h2 className="text-xl font-black text-white tracking-tight uppercase">AutoTask Control Core</h2>
              <span className={cn(
                "px-3 py-1 rounded-full text-[10px] font-black uppercase tracking-widest border",
                status.emergency_stop ? "bg-red-500/20 text-red-400 border-red-500/30" :
                status.state === 'observing' ? "bg-green-500/20 text-green-400 border-green-500/30" :
                status.state === 'executing' ? "bg-accent-blue/20 text-accent-blue border-accent-blue/30" :
                "bg-white/5 text-zinc-400 border-white/10"
              )}>
                {status.emergency_stop ? "KILLSWITCH ENGAGED" : status.state}
              </span>
            </div>
            <p className="text-xs text-text-dim mt-1">
              {status.emergency_stop ? "All execution and observation locked. Reset killswitch to resume." :
               status.state === 'observing' ? "Passively recording desktop UI events & mining workflow patterns." :
               status.state === 'executing' ? "Executing automated desktop task sequence..." :
               "Agent is idle. Click Start Observation to begin learning."}
            </p>
          </div>
        </div>

        {/* Action Controls */}
        <div className="flex flex-wrap items-center gap-4 w-full lg:w-auto">
          {status.emergency_stop ? (
            <button
              onClick={handleResetEmergencyStop}
              className="flex-1 lg:flex-initial flex items-center justify-center gap-2 px-6 py-3.5 bg-amber-500/20 text-amber-400 border border-amber-500/40 hover:bg-amber-500/30 rounded-2xl text-xs font-black uppercase tracking-widest transition-all shadow-lg"
            >
              <RotateCcw className="w-4 h-4" />
              Reset Emergency Stop
            </button>
          ) : (
            <button
              onClick={handleToggleObservation}
              className={cn(
                "flex-1 lg:flex-initial flex items-center justify-center gap-2 px-6 py-3.5 rounded-2xl text-xs font-black uppercase tracking-widest transition-all shadow-lg",
                status.state === 'observing'
                  ? "bg-amber-500/20 text-amber-300 border border-amber-500/30 hover:bg-amber-500/30"
                  : "bg-green-500/20 text-green-300 border border-green-500/30 hover:bg-green-500/30"
              )}
            >
              {status.state === 'observing' ? <Pause className="w-4 h-4" /> : <Play className="w-4 h-4" />}
              {status.state === 'observing' ? "Pause Observation" : "Start Observation"}
            </button>
          )}

          <button
            onClick={handleEmergencyStop}
            disabled={status.emergency_stop}
            className={cn(
              "flex-1 lg:flex-initial flex items-center justify-center gap-2 px-6 py-3.5 rounded-2xl text-xs font-black uppercase tracking-widest transition-all shadow-xl",
              status.emergency_stop
                ? "bg-zinc-800 text-zinc-500 cursor-not-allowed border border-white/5"
                : "bg-red-500/30 text-red-300 border border-red-500/50 hover:bg-red-500/40 shadow-red-500/10"
            )}
          >
            <AlertOctagon className="w-4 h-4" />
            Killswitch (Stop)
          </button>
        </div>
      </div>

      {/* Real-time Counters */}
      <div className="grid grid-cols-1 sm:grid-cols-3 gap-4 pt-4 border-t border-white/5">
        <div className="p-4 rounded-2xl bg-white/[0.02] border border-white/5 flex items-center justify-between">
          <div>
            <p className="text-[10px] font-black text-text-dim uppercase tracking-widest">Events Captured</p>
            <p className="text-2xl font-light text-white tracking-tight mt-1">{status.events_captured_count}</p>
          </div>
          <Activity className="w-5 h-5 text-accent-blue opacity-50" />
        </div>

        <div className="p-4 rounded-2xl bg-white/[0.02] border border-white/5 flex items-center justify-between">
          <div>
            <p className="text-[10px] font-black text-text-dim uppercase tracking-widest">Workflows Detected</p>
            <p className="text-2xl font-light text-purple-400 tracking-tight mt-1">{status.detected_workflows_count}</p>
          </div>
          <Cpu className="w-5 h-5 text-purple-400 opacity-50" />
        </div>

        <div className="p-4 rounded-2xl bg-white/[0.02] border border-white/5 flex items-center justify-between">
          <div>
            <p className="text-[10px] font-black text-text-dim uppercase tracking-widest">Approved Automations</p>
            <p className="text-2xl font-light text-green-400 tracking-tight mt-1">{status.approved_workflows_count}</p>
          </div>
          <ShieldCheck className="w-5 h-5 text-green-400 opacity-50" />
        </div>
      </div>
    </div>
  );
}
