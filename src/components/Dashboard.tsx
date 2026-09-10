import React, { useState, useEffect } from 'react';
import ReactMarkdown from 'react-markdown';
import { 
  BarChart, Bar, XAxis, YAxis, CartesianGrid, Tooltip, ResponsiveContainer, AreaChart, Area 
} from 'recharts';
import { 
  Zap, 
  CheckCircle2, 
  Clock, 
  AlertCircle,
  TrendingUp,
  Sparkles,
  ArrowRight
} from 'lucide-react';
import { motion } from 'motion/react';
import { cn } from '@/lib/utils';
import { analyzeActivity } from '@/services/geminiService';
import { agentApi, AgentStatus, OperationalMetrics } from '@/services/agentApi';

interface DashboardProps {
  onReviewAutomations?: () => void;
}

export function Dashboard({ onReviewAutomations }: DashboardProps) {
  const [recommendation, setRecommendation] = useState<string | null>(null);
  const [status, setStatus] = useState<AgentStatus | null>(null);
  const [metrics, setMetrics] = useState<OperationalMetrics | null>(null);

  useEffect(() => {
    async function loadDashboardData() {
      try {
        const [logs, st, operationalMetrics] = await Promise.all([
          agentApi.getAuditLogs().catch(() => []),
          agentApi.getStatus().catch(() => null),
          agentApi.getMetrics().catch(() => null),
        ]);
        if (st) setStatus(st);
        if (operationalMetrics) setMetrics(operationalMetrics);
        const rec = await analyzeActivity(logs, operationalMetrics);
        setRecommendation(rec);
      } catch (err) {
        console.warn('Dashboard data fetch error:', err);
      }
    }
    loadDashboardData();
  }, []);

  useEffect(() => {
    const refreshMetrics = () => {
      agentApi.getMetrics().then(setMetrics).catch((err) => {
        console.warn('Dashboard metrics refresh error:', err);
      });
    };
    const intervalId = window.setInterval(refreshMetrics, 5000);
    return () => window.clearInterval(intervalId);
  }, []);

  const stats = [
    { 
      label: 'Automations Run', 
      value: metrics ? String(metrics.automations_run) : '—',
      icon: Zap, 
      color: 'text-amber-500', 
      bg: 'bg-amber-50' 
    },
    { 
      label: 'Tasks Completed', 
      value: metrics?.success_rate === null || !metrics ? '—' : `${metrics.success_rate.toFixed(1)}%`,
      icon: CheckCircle2, 
      color: 'text-green-500', 
      bg: 'bg-green-50' 
    },
    { 
      label: 'Hours Saved', 
      value: metrics?.hours_saved === null || !metrics ? '—' : `${metrics.hours_saved.toFixed(1)}h`,
      icon: Clock, 
      color: 'text-blue-500', 
      bg: 'bg-blue-50' 
    },
    { 
      label: 'Errors Caught', 
      value: metrics ? String(metrics.errors_caught) : '—',
      icon: AlertCircle, 
      color: 'text-red-500', 
      bg: 'bg-red-50' 
    },
  ];

  return (
    <div className="space-y-8 animate-in fade-in duration-500">
      <div className="flex items-center justify-between">
        <div>
          <h1 className="text-2xl font-bold text-white tracking-tight">System Overview</h1>
          <p className="text-sm text-text-dim">Autonomous activity monitoring is active.</p>
        </div>
        <div className="flex gap-2">
          <div className="flex items-center gap-2 px-3 py-1 bg-green-500/10 text-green-400 rounded-full text-xs font-medium border border-green-500/20">
            <div className="w-1.5 h-1.5 bg-green-500 rounded-full animate-pulse shadow-[0_0_8px_#10B981]" />
            AI Training Live
          </div>
        </div>
      </div>

      {recommendation && (
        <motion.div 
          initial={{ opacity: 0, y: -10 }}
          animate={{ opacity: 1, y: 0 }}
          className="p-8 glass-panel rounded-[2.5rem] shadow-2xl flex flex-col md:flex-row items-start md:items-center justify-between gap-8 border border-white/10 relative overflow-hidden"
        >
          <div className="absolute top-0 right-0 p-12 opacity-5 pointer-events-none">
            <Sparkles className="w-32 h-32 text-accent-blue" />
          </div>

          <div className="flex items-start gap-6 relative z-10 flex-1">
            <div className="p-4 bg-accent-blue/10 rounded-2xl border border-accent-blue/20 shrink-0">
              <Sparkles className="w-6 h-6 text-accent-blue neon-glow-blue" />
            </div>
            <div className="flex-1 min-w-0">
              <h4 className="font-bold text-xl text-white tracking-tight leading-tight mb-4">AI Recommendation</h4>
              <div className="text-text-dim text-sm leading-relaxed max-w-3xl space-y-4">
                <ReactMarkdown 
                  components={{
                    p: ({children}) => <p className="mb-4 last:mb-0">{children}</p>,
                    ul: ({children}) => <ul className="list-disc pl-5 mb-4 space-y-2">{children}</ul>,
                    li: ({children}) => <li className="text-text-dim/80">{children}</li>,
                    strong: ({children}) => <strong className="text-accent-blue font-bold tracking-wide">{children}</strong>,
                    h1: ({children}) => <h1 className="text-white font-black text-lg mt-6 mb-2">{children}</h1>,
                    h2: ({children}) => <h2 className="text-white font-black text-base mt-4 mb-2">{children}</h2>,
                    h3: ({children}) => <h3 className="text-white font-bold text-sm mt-3 mb-1 uppercase tracking-widest">{children}</h3>,
                  }}
                >
                  {recommendation}
                </ReactMarkdown>
              </div>
            </div>
          </div>
          <button
            onClick={onReviewAutomations}
            className="flex items-center gap-3 px-8 py-4 bg-white text-bg-dark rounded-2xl text-[10px] font-black uppercase tracking-[0.2em] hover:bg-accent-blue hover:text-white transition-all shadow-xl shadow-black/20 shrink-0 relative z-10 group"
          >
            Review Automations
            <ArrowRight className="w-4 h-4 group-hover:translate-x-1 transition-transform" />
          </button>
        </motion.div>
      )}

      <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-4 gap-6">
        {stats.map((stat, i) => (
          <motion.div
            initial={{ opacity: 0, y: 20 }}
            animate={{ opacity: 1, y: 0 }}
            transition={{ delay: i * 0.1 }}
            key={stat.label}
            className="p-8 glass-panel rounded-[2rem] shadow-xl group hover:border-accent-blue/30 transition-all duration-300"
          >
            <div className="flex items-start justify-between">
              <div>
                <p className="text-[10px] font-black uppercase tracking-[0.2em] text-text-dim mb-2">{stat.label}</p>
                <h3 className="text-4xl font-light text-accent-blue neon-glow-blue tracking-tighter">{stat.value}</h3>
              </div>
              <div className={cn("p-3 rounded-2xl bg-white/5 border border-white/10 group-hover:bg-accent-blue/10 transition-colors", stat.color.replace('text-', 'text-'))}>
                <stat.icon className="w-6 h-6" />
              </div>
            </div>
            <div className="mt-6 pt-6 border-t border-white/5 flex items-center gap-2 text-xs font-bold text-green-400">
              <TrendingUp className="w-3 h-3" />
              <span>{stat.label === 'Hours Saved' && metrics && !metrics.hours_saved_tracked ? 'Savings tracking unavailable' : 'Based on recorded activity'}</span>
            </div>
          </motion.div>
        ))}
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-2 gap-8">
        <div className="p-8 glass-panel rounded-[2rem]">
          <div className="flex items-center justify-between mb-8">
            <div>
              <h3 className="text-xl font-bold text-white tracking-tight">Task Efficiency</h3>
              <p className="text-xs text-text-dim uppercase tracking-widest font-bold mt-1">Resource allocation index</p>
            </div>
            <select className="text-[10px] font-black uppercase tracking-widest border border-white/10 bg-white/5 rounded-full px-4 py-2 text-white focus:outline-none focus:ring-1 focus:ring-accent-blue/50 transition-all">
              <option>Insights: Last 7 days</option>
              <option>Insights: Last 30 days</option>
            </select>
          </div>
          <div className="h-[320px] w-full">
            <ResponsiveContainer width="100%" height="100%">
              <AreaChart data={(metrics?.executions_by_day || []).slice(-7).map((item) => ({ name: item.date.slice(5), tasks: item.completed }))}>
                <defs>
                  <linearGradient id="colorTasks" x1="0" y1="0" x2="0" y2="1">
                    <stop offset="5%" stopColor="#00D1FF" stopOpacity={0.2}/>
                    <stop offset="95%" stopColor="#00D1FF" stopOpacity={0}/>
                  </linearGradient>
                </defs>
                <CartesianGrid strokeDasharray="3 3" vertical={false} stroke="rgba(255,255,255,0.03)" />
                <XAxis 
                  dataKey="name" 
                  axisLine={false} 
                  tickLine={false} 
                  tick={{ fontSize: 10, fill: '#94A3B8', fontWeight: 700 }} 
                />
                <YAxis 
                  axisLine={false} 
                  tickLine={false} 
                  tick={{ fontSize: 10, fill: '#94A3B8', fontWeight: 700 }} 
                />
                <Tooltip 
                  contentStyle={{ 
                    backgroundColor: 'rgba(5, 7, 10, 0.9)', 
                    borderRadius: '16px', 
                    border: '1px solid rgba(255, 255, 255, 0.1)', 
                    backdropFilter: 'blur(10px)',
                    boxShadow: '0 10px 30px rgba(0,0,0,0.5)'
                  }}
                  itemStyle={{ color: '#00D1FF', fontWeight: 700 }}
                />
                <Area type="monotone" dataKey="tasks" stroke="#00D1FF" fillOpacity={1} fill="url(#colorTasks)" strokeWidth={3} />
              </AreaChart>
            </ResponsiveContainer>
          </div>
        </div>

        <div className="p-8 glass-panel rounded-[2rem]">
          <div className="flex items-center justify-between mb-8">
            <div>
              <h3 className="text-xl font-bold text-white tracking-tight">Automations by Day</h3>
              <p className="text-xs text-text-dim uppercase tracking-widest font-bold mt-1">Recorded executions</p>
            </div>
            <div className="flex items-center gap-2">
              <div className="w-3 h-3 bg-accent-blue rounded-sm neon-border-blue" />
              <span className="text-[10px] font-black uppercase text-text-dim tracking-widest">Automations</span>
            </div>
          </div>
          <div className="h-[320px] w-full">
            <ResponsiveContainer width="100%" height="100%">
              <BarChart data={(metrics?.executions_by_day || []).slice(-7).map((item) => ({ name: item.date.slice(5), saved: item.automations }))}>
                <CartesianGrid strokeDasharray="3 3" vertical={false} stroke="rgba(255,255,255,0.03)" />
                <XAxis dataKey="name" axisLine={false} tickLine={false} tick={{ fontSize: 10, fill: '#94A3B8', fontWeight: 700 }} />
                <YAxis axisLine={false} tickLine={false} tick={{ fontSize: 10, fill: '#94A3B8', fontWeight: 700 }} />
                <Tooltip 
                  cursor={{ fill: 'rgba(255,255,255,0.02)' }}
                  contentStyle={{ 
                    backgroundColor: 'rgba(5, 7, 10, 0.9)', 
                    borderRadius: '16px', 
                    border: '1px solid rgba(255, 255, 255, 0.1)', 
                    backdropFilter: 'blur(10px)'
                  }}
                />
                <Bar dataKey="saved" fill="#00D1FF" radius={[6, 6, 0, 0]} barSize={28} />
              </BarChart>
            </ResponsiveContainer>
          </div>
        </div>
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-3 gap-8">
        <div className="lg:col-span-2 p-8 glass-panel rounded-[2rem]">
          <h4 className="text-sm font-black uppercase tracking-widest text-white mb-6">Learning Sources</h4>
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
            {[
              { source: 'Activity Logs', reliability: 'High', color: 'text-accent-blue', desc: 'Real-time telemetry' },
              { source: 'External Sync', reliability: 'Medium', color: 'text-purple-400', desc: 'Workflow registry' },
              { source: 'Manual Tags', reliability: 'Direct', color: 'text-green-400', desc: 'User authorizations' },
            ].map((src) => (
              <div key={src.source} className="p-4 rounded-2xl bg-white/[0.02] border border-white/5 flex flex-col justify-between hover:border-accent-blue/30 transition-all">
                <span className="text-sm font-medium text-white mb-1">{src.source}</span>
                <div className="flex items-center justify-between mt-2 pt-2 border-t border-white/5">
                  <span className="text-[10px] text-text-dim">{src.desc}</span>
                  <span className={cn("text-[10px] font-black uppercase tracking-widest", src.color)}>{src.reliability}</span>
                </div>
              </div>
            ))}
          </div>
        </div>

        <div className="p-8 glass-panel rounded-[2rem] flex flex-col justify-between">
          <div>
            <h4 className="text-sm font-black uppercase tracking-widest text-white mb-2">Security Status</h4>
            <p className="text-xs text-text-dim mb-4">Autonomous execution safety guardrails</p>
          </div>
          <div className="p-4 bg-green-500/5 border border-green-500/20 rounded-2xl flex items-center justify-center gap-3 text-green-400">
            <CheckCircle2 className="w-4 h-4" />
            <span className="text-[10px] font-black uppercase tracking-widest">Encrypted Auth Active</span>
          </div>
        </div>
      </div>
    </div>
  );
}
