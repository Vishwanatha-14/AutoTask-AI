import React, { useState, useEffect } from 'react';
import { agentApi } from '@/services/agentApi';
import { Shield, EyeOff, Sliders, CheckCircle2, KeyRound } from 'lucide-react';
import { cn } from '@/lib/utils';

export function PrivacySettingsView() {
  const [settings, setSettings] = useState<any>(null);
  const [aiStatus, setAiStatus] = useState<any>(null);
  const [aiKeyInput, setAiKeyInput] = useState('');
  const [aiBusy, setAiBusy] = useState(false);
  const [aiMessage, setAiMessage] = useState<string | null>(null);
  const [aiError, setAiError] = useState<string | null>(null);

  useEffect(() => {
    agentApi.getPrivacySettings()
      .then(setSettings)
      .catch(err => console.error('Failed to load privacy settings:', err));
    agentApi.getAiStatus()
      .then(setAiStatus)
      .catch(err => console.error('Failed to load AI status:', err));
  }, []);

  const refreshAiStatus = async () => {
    try {
      setAiStatus(await agentApi.getAiStatus());
    } catch (err) {
      console.error('Failed to refresh AI status:', err);
    }
  };

  const handleSaveAiKey = async () => {
    setAiBusy(true);
    setAiMessage(null);
    setAiError(null);
    try {
      const result = await agentApi.setAiKey(aiKeyInput.trim());
      setAiKeyInput('');
      setAiMessage(`${result.message} (${result.masked})`);
      await refreshAiStatus();
    } catch (err: any) {
      setAiError(err.message || 'Failed to store API key.');
    } finally {
      setAiBusy(false);
    }
  };

  const handleRemoveAiKey = async () => {
    setAiBusy(true);
    setAiMessage(null);
    setAiError(null);
    try {
      const result = await agentApi.removeAiKey();
      setAiMessage(result.message);
      await refreshAiStatus();
    } catch (err: any) {
      setAiError(err.message || 'Failed to remove API key.');
    } finally {
      setAiBusy(false);
    }
  };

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

        {/* Gemini AI Configuration (key stays backend-only; UI shows status only) */}
        <div className="p-6 glass-panel rounded-[2rem] border border-white/10 space-y-4">
          <div className="flex items-center gap-3">
            <KeyRound className="w-5 h-5 text-accent-blue" />
            <h3 className="font-bold text-white text-lg">Gemini AI Configuration</h3>
          </div>
          <p className="text-xs text-text-dim">Provide a Gemini API key to enable AI planning and reports. The key is stored backend-only and never displayed in full.</p>

          <div className="flex items-center gap-3 text-xs">
            <span className={cn(
              "px-3 py-1 rounded-full border text-[10px] font-black uppercase",
              aiStatus?.configured
                ? "bg-green-500/20 text-green-400 border-green-500/30"
                : "bg-white/5 text-text-dim border-white/10"
            )}>
              {aiStatus ? (aiStatus.configured ? `Configured${aiStatus.source ? ` (${aiStatus.source})` : ''}` : 'Not configured') : 'Checking...'}
            </span>
            {aiStatus?.masked && (
              <span className="font-mono text-zinc-300">{aiStatus.masked}</span>
            )}
          </div>

          {aiStatus && !aiStatus.configured && (
            <p className="text-[11px] text-zinc-400">AI features use the local fallback until a key is configured. The application works without one.</p>
          )}

          <div className="flex flex-col sm:flex-row gap-3">
            <input
              type="password"
              value={aiKeyInput}
              onChange={(e) => setAiKeyInput(e.target.value)}
              placeholder="Paste Gemini API key"
              autoComplete="off"
              className="flex-1 px-4 py-3 rounded-xl bg-white/5 border border-white/10 text-sm text-white outline-none focus:border-accent-blue/50 font-mono"
            />
            <button
              onClick={handleSaveAiKey}
              disabled={aiBusy || !aiKeyInput.trim()}
              className="px-6 py-3 bg-accent-blue/20 text-accent-blue border border-accent-blue/40 rounded-xl text-xs font-black uppercase tracking-widest disabled:opacity-40"
            >
              {aiBusy ? 'Saving...' : 'Save Key'}
            </button>
            {aiStatus?.configured && aiStatus?.source === 'stored' && (
              <button
                onClick={handleRemoveAiKey}
                disabled={aiBusy}
                className="px-6 py-3 bg-red-500/10 text-red-300 border border-red-500/30 rounded-xl text-xs font-black uppercase tracking-widest disabled:opacity-40"
              >
                Remove
              </button>
            )}
          </div>

          {aiMessage && (
            <p className="text-xs text-green-300">{aiMessage}</p>
          )}
          {aiError && (
            <p className="text-xs text-red-300">{aiError}</p>
          )}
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
