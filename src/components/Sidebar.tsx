import React from 'react';
import { User as FirebaseUser } from 'firebase/auth';
import { 
  LayoutDashboard, 
  Settings, 
  Zap, 
  BarChart3, 
  Radio,
  ShieldCheck,
  User,
  LogOut,
  LogIn
} from 'lucide-react';
import { cn } from '@/lib/utils';
import { motion } from 'motion/react';

interface SidebarProps {
  activeTab: string;
  setActiveTab: (tab: string) => void;
  user: FirebaseUser | null;
  onLogout: () => void;
  onLogin: () => void;
  isAuthenticating?: boolean;
}

const navItems = [
  { id: 'dashboard', label: 'Dashboard', icon: LayoutDashboard },
  { id: 'workflows', label: 'Workflow Studio', icon: Zap },
  { id: 'stream', label: 'Live Telemetry', icon: Radio },
  { id: 'audit', label: 'Security Audit', icon: ShieldCheck },
  { id: 'reports', label: 'Reports', icon: BarChart3 },
  { id: 'settings', label: 'Privacy & Guardrails', icon: Settings },
];

export function Sidebar({ activeTab, setActiveTab, user, onLogout, onLogin, isAuthenticating }: SidebarProps) {
  return (
    <aside className="w-64 bg-black/40 backdrop-blur-md border-r border-border-subtle flex flex-col h-screen sticky top-0 overflow-y-auto">
      <div className="p-8">
        <div className="flex items-center gap-3 mb-10 group cursor-default">
          <div className="w-10 h-10 bg-accent-blue/10 rounded-xl flex items-center justify-center border border-accent-blue/20 group-hover:bg-accent-blue/20 transition-all duration-300">
            <Zap className="text-accent-blue w-6 h-6 neon-glow-blue" />
          </div>
          <div className="flex flex-col -space-y-1">
            <span className="font-sans font-black text-xl tracking-tighter text-white uppercase italic">AutoTask</span>
            <span className="font-sans font-bold text-[10px] tracking-[0.3em] text-accent-blue uppercase">Artificial Intelligence</span>
          </div>
        </div>

        <nav className="space-y-2">
          {navItems.map((item) => (
            <button
              key={item.id}
              onClick={() => setActiveTab(item.id)}
              className={cn(
                "w-full flex items-center justify-between px-4 py-3 text-sm font-semibold rounded-xl transition-all duration-300 group",
                activeTab === item.id 
                  ? "bg-white/5 text-white shadow-[inset_0_0_0_1px_rgba(255,255,255,0.1)]" 
                  : "text-text-dim hover:text-white hover:bg-white/[0.02]"
              )}
            >
              <div className="flex items-center gap-4">
                <item.icon className={cn(
                  "w-5 h-5 transition-transform duration-300 group-hover:scale-110",
                  activeTab === item.id ? "text-accent-blue neon-glow-blue" : "text-text-dim group-hover:text-zinc-300"
                )} />
                {item.label}
              </div>
              {activeTab === item.id && (
                <motion.div layoutId="active-indicator" className="w-1.5 h-1.5 bg-accent-blue rounded-full neon-border-blue shadow-[0_0_8px_#00D1FF]" />
              )}
            </button>
          ))}
        </nav>
      </div>

      <div className="mt-auto p-6 border-t border-border-subtle space-y-6">
        {user ? (
          <>
            <div className="flex items-center gap-4 px-2">
              <div className="w-10 h-10 rounded-xl bg-white/5 flex items-center justify-center overflow-hidden border border-border-subtle p-0.5">
                {user?.photoURL ? (
                  <img src={user.photoURL} alt="User profile" referrerPolicy="no-referrer" className="w-full h-full object-cover rounded-lg" />
                ) : (
                  <User className="w-5 h-5 text-text-dim" />
                )}
              </div>
              <div className="flex-1 min-w-0 text-left">
                <p className="text-sm font-bold text-white truncate leading-none mb-1">{user?.displayName || 'User'}</p>
                <p className="text-[10px] text-text-dim truncate uppercase tracking-widest font-bold">Priority Tier</p>
              </div>
            </div>
            <button 
              onClick={onLogout}
              className="w-full flex items-center gap-4 px-4 py-3 text-sm font-bold text-text-dim hover:text-red-400 hover:bg-red-400/5 rounded-xl transition-all duration-300"
            >
              <LogOut className="w-5 h-5" />
              Sign Out
            </button>
          </>
        ) : (
          <button 
            onClick={onLogin}
            disabled={isAuthenticating}
            className="w-full flex items-center justify-center gap-3 px-4 py-4 text-sm font-bold text-bg-dark bg-accent-blue rounded-xl hover:brightness-110 active:scale-95 disabled:opacity-60 disabled:cursor-not-allowed transition-all duration-300 shadow-lg shadow-accent-blue/20"
          >
            {isAuthenticating ? (
              <>
                <div className="w-4 h-4 border-2 border-bg-dark border-t-transparent rounded-full animate-spin" />
                <span>Signing In...</span>
              </>
            ) : (
              <>
                <LogIn className="w-5 h-5" />
                <span>Sign In</span>
              </>
            )}
          </button>
        )}
      </div>
    </aside>
  );
}
