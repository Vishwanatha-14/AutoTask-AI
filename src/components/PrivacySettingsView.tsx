import React, { useState, useEffect } from 'react';
import { agentApi } from '@/services/agentApi';
import { Shield, EyeOff, Sliders, CheckCircle2 } from 'lucide-react';
import { cn } from '@/lib/utils';

export function PrivacySettingsView() {
  const [settings, setSettings] = useState<any>(null);

  useEffect(() => {
    agentApi.getPrivacySettings()
      .then(setSettings)
      .catch(err => console.error('Failed to load privacy settings:', err));
  }, []);

  if (!settings) {
    return <div className="p-8 text-center text-xs text-text-dim uppercase font-bold">Loading privacy protocols...</div>;
  }

  return (
    <div className="space-y-8 animate-in fade-in duration-500 max-w-4xl">
      <div>
        <h1 className="text-3xl font-black text-white tracking-tight uppercase">Privacy & Guardrail Protocols</h1>
        <p className="text-xs text-text-dim mt-1">Configure application isolation, credential redaction, and pattern thresholds.</p>
      </div>

      <div className="space-y-6">
        {/* Ignored Applications */}
        <div className="p-6 glass-panel rounded-[2rem] border border-white/10 space-y-4">
          <div className="flex items-center gap-3">
            <EyeOff className="w-5 h-5 text-amber-400" />
            <h3 className="font-bold text-white text-lg">Application Blocklist</h3>
          </div>
          <p className="text-xs text-text-dim">AutoTask AI automatically ignores window events and keystrokes from sensitive applications.</p>
          
          <div className="flex flex-wrap gap-2 pt-2">
            {settings.ignored_apps.map((app: string) => (
              <span key={app} className="px-3 py-1.5 bg-white/5 border border-white/10 text-zinc-300 rounded-xl text-xs font-mono font-medium">
                {app}
              </span>
            ))}
          </div>
        </div>

        {/* Sensitive Field Redaction */}
        <div className="p-6 glass-panel rounded-[2rem] border border-white/10 flex items-center justify-between">
          <div className="space-y-1">
            <div className="flex items-center gap-3">
              <Shield className="w-5 h-5 text-green-400" />
              <h3 className="font-bold text-white text-lg">Automatic Credential Redaction</h3>
            </div>
            <p className="text-xs text-text-dim">Passcode, Credit Card, and Password fields are masked before saving to memory.</p>
          </div>
          <span className="px-3 py-1 bg-green-500/20 text-green-400 border border-green-500/30 text-[10px] font-black uppercase rounded-full">
            Active
          </span>
        </div>

        {/* Confidence Thresholds */}
        <div className="p-6 glass-panel rounded-[2rem] border border-white/10 space-y-4">
          <div className="flex items-center gap-3">
            <Sliders className="w-5 h-5 text-accent-blue" />
            <h3 className="font-bold text-white text-lg">Pattern Quality & Execution Thresholds</h3>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-2 gap-4 pt-2">
            <div className="p-4 rounded-2xl bg-white/[0.02] border border-white/5 space-y-1">
              <span className="text-[10px] font-black uppercase tracking-widest text-text-dim">Suggestion Threshold</span>
              <p className="text-2xl font-light text-accent-blue">{(settings.threshold_suggest * 100).toFixed(0)}%</p>
              <p className="text-[11px] text-zinc-400">Minimum pattern confidence to suggest a workflow in Studio.</p>
            </div>

            <div className="p-4 rounded-2xl bg-white/[0.02] border border-white/5 space-y-1">
              <span className="text-[10px] font-black uppercase tracking-widest text-text-dim">Auto-Execution Threshold</span>
              <p className="text-2xl font-light text-green-400">{(settings.threshold_auto_execute * 100).toFixed(0)}%</p>
              <p className="text-[11px] text-zinc-400">Minimum confidence required for low-risk autonomous auto-execution.</p>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
