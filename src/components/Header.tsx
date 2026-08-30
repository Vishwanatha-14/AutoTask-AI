import React from 'react';
import { Search, Bell, Sparkles, Plus } from 'lucide-react';
import { User } from 'firebase/auth';

interface HeaderProps {
  user: User | null;
  welcomeText: string;
  onAddNew: () => void;
  onLogin: () => void;
  isAuthenticating?: boolean;
}

export function Header({ user, welcomeText, onAddNew, onLogin, isAuthenticating }: HeaderProps) {
  return (
    <header className="px-10 py-8 flex items-end justify-between border-b border-border-subtle bg-black/10 backdrop-blur-sm">
      <div className="welcome-text">
        <h1 className="text-3xl font-black text-white tracking-tight mb-1">
          Hello, {user?.displayName?.split(' ')[0] || 'Guest'}
        </h1>
        <p className="text-text-dim text-sm font-medium">
          {user ? welcomeText : 'Neural matrix initialized. Sign in to sync your workflows.'}
        </p>
      </div>

      <div className="flex items-center gap-6">
        <div className="relative group hidden md:block">
          <Search className="w-4 h-4 text-text-dim absolute left-3 top-1/2 -translate-y-1/2 group-focus-within:text-accent-blue transition-colors" />
          <input 
            type="text" 
            placeholder="Search workflows..." 
            className="bg-white/5 border border-border-subtle rounded-xl py-2 pl-10 pr-4 text-xs text-white focus:outline-none focus:ring-1 focus:ring-accent-blue/50 w-64 transition-all"
          />
        </div>
        
        <button className="p-2.5 bg-white/5 border border-border-subtle rounded-xl text-text-dim hover:text-white hover:bg-white/10 transition-all relative">
          <Bell className="w-5 h-5" />
          <div className="absolute top-2.5 right-2.5 w-1.5 h-1.5 bg-accent-blue rounded-full neon-border-blue shadow-[0_0_8px_#00D1FF]" />
        </button>

        {user ? (
          <button 
            onClick={onAddNew}
            className="flex items-center gap-2 bg-accent-blue text-bg-dark px-5 py-2.5 rounded-xl text-xs font-black uppercase tracking-widest hover:brightness-110 active:scale-95 transition-all shadow-lg shadow-accent-blue/20"
          >
            <Plus className="w-4 h-4 stroke-[3]" />
            New Workflow
          </button>
        ) : (
          <button 
            onClick={onLogin}
            disabled={isAuthenticating}
            className="flex items-center gap-2 bg-white text-bg-dark px-5 py-2.5 rounded-xl text-xs font-black uppercase tracking-widest hover:bg-zinc-200 active:scale-95 disabled:opacity-60 disabled:cursor-not-allowed transition-all shadow-lg"
          >
            {isAuthenticating ? (
              <>
                <div className="w-3.5 h-3.5 border-2 border-bg-dark border-t-transparent rounded-full animate-spin" />
                Signing In...
              </>
            ) : (
              'Sign In to Start'
            )}
          </button>
        )}
      </div>
    </header>
  );
}
