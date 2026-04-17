import React, { useState, useEffect } from 'react';
import { Sidebar } from './components/Sidebar';
import { Header } from './components/Header';
import { Dashboard } from './components/Dashboard';
import { Plus, Zap, Settings as SettingsIcon, History, LogIn } from 'lucide-react';
import { WorkflowBuilder } from './components/WorkflowBuilder';
import { ReportViewer } from './components/ReportViewer';
import { Workflow } from './types';
import { auth, db, googleProvider, handleFirestoreError, OperationType } from './firebase';
import { 
  onAuthStateChanged, 
  signInWithPopup, 
  signOut, 
  User 
} from 'firebase/auth';
import { 
  collection, 
  onSnapshot, 
  query, 
  where, 
  addDoc, 
  setDoc,
  doc,
  getDocFromServer
} from 'firebase/firestore';
import { cn } from './lib/utils';

export default function App() {
  const [user, setUser] = useState<User | null>(null);
  const [isAuthReady, setIsAuthReady] = useState(false);
  const [activeTab, setActiveTab] = useState('dashboard');
  const [isBuilderOpen, setIsBuilderOpen] = useState(false);
  const [workflows, setWorkflows] = useState<Workflow[]>([]);
  const [welcomeText, setWelcomeText] = useState('AI has optimized 12 hours of your schedule today.');

  // Test Connection to Firestore
  useEffect(() => {
    async function testConnection() {
      try {
        await getDocFromServer(doc(db, 'test', 'connection'));
      } catch (error) {
        if(error instanceof Error && error.message.includes('the client is offline')) {
          console.error("Please check your Firebase configuration.");
        }
      }
    }
    testConnection();
  }, []);

  useEffect(() => {
    const unsubscribe = onAuthStateChanged(auth, (u) => {
      setUser(u);
      setIsAuthReady(true);
    });
    return () => unsubscribe();
  }, []);

  useEffect(() => {
    if (!user) {
      setWorkflows([]);
      return;
    }

    const q = query(collection(db, 'workflows'), where('userId', '==', user.uid));
    const unsubscribe = onSnapshot(q, (snapshot) => {
      const wfs = snapshot.docs.map(doc => ({ id: doc.id, ...doc.data() } as Workflow));
      setWorkflows(wfs);
    }, (error) => {
      handleFirestoreError(error, OperationType.LIST, 'workflows');
    });

    return () => unsubscribe();
  }, [user]);

  const handleLogin = async () => {
    try {
      const result = await signInWithPopup(auth, googleProvider);
      const u = result.user;
      
      // Create profile if not exists
      const userRef = doc(db, 'users', u.uid);
      await setDoc(userRef, {
        uid: u.uid,
        email: u.email,
        displayName: u.displayName,
        preferences: { theme: 'light', automationLevel: 'assisted' }
      }, { merge: true });

    } catch (error) {
      console.error('Login failed:', error);
    }
  };

  const handleLogout = () => signOut(auth);

  const handleSaveWorkflow = async (workflowData: Partial<Workflow>) => {
    if (!user) return;

    try {
      const newWorkflow = {
        userId: user.uid,
        status: 'idle',
        createdAt: new Date().toISOString(),
        steps: [],
        ...workflowData
      };
      
      await addDoc(collection(db, 'workflows'), newWorkflow);
      setIsBuilderOpen(false);
    } catch (error) {
      handleFirestoreError(error, OperationType.CREATE, 'workflows');
    }
  };

  if (!isAuthReady) {
    return (
      <div className="h-screen flex items-center justify-center bg-zinc-900 font-sans">
        <div className="flex flex-col items-center gap-4">
          <Zap className="w-12 h-12 animate-pulse text-accent-blue" />
          <p className="text-text-dim font-medium uppercase tracking-widest text-xs">Initializing Neural Matrix...</p>
        </div>
      </div>
    );
  }

  const renderContent = () => {
    switch (activeTab) {
      case 'dashboard':
        return <Dashboard />;
      case 'workflows':
        return <WorkflowsView workflows={workflows} onAdd={() => setIsBuilderOpen(true)} />;
      case 'calendar':
        return <CalendarPlaceholder />;
      case 'reports':
        return <ReportViewer />;
      case 'history':
        return <HistoryPlaceholder />;
      case 'settings':
        return <SettingsPlaceholder />;
      default:
        return <Dashboard />;
    }
  };

  return (
    <div className="flex h-screen text-[#E2E8F0] font-sans selection:bg-accent-blue selection:text-bg-dark overflow-hidden bg-bg-dark">
      <Sidebar 
        activeTab={activeTab} 
        setActiveTab={setActiveTab} 
        user={user} 
        onLogout={handleLogout} 
        onLogin={handleLogin}
      />
      
      <main className="flex-1 flex flex-col overflow-hidden">
        <Header user={user} welcomeText={welcomeText} onAddNew={() => setIsBuilderOpen(true)} onLogin={handleLogin} />
        <div className="flex-1 overflow-y-auto p-10">
          <div className="max-w-7xl mx-auto space-y-10">
            {renderContent()}
          </div>
        </div>
      </main>

      {isBuilderOpen && (
        <WorkflowBuilder 
          onSave={handleSaveWorkflow} 
          onClose={() => setIsBuilderOpen(false)} 
        />
      )}
    </div>
  );
}

function WorkflowsView({ workflows, onAdd }: { workflows: Workflow[], onAdd: () => void }) {
  return (
    <div className="space-y-10">
      <div className="flex items-center justify-between">
        <div>
          <h1 className="text-3xl font-black text-white tracking-tight">Automation Matrix</h1>
          <p className="text-[10px] text-text-dim uppercase tracking-[0.2em] font-black mt-1">Design and manage high-precision task nodes</p>
        </div>
        <button 
          onClick={onAdd}
          className="flex items-center gap-3 px-8 py-3 bg-white text-bg-dark rounded-2xl text-[10px] font-black uppercase tracking-[0.2em] hover:bg-accent-blue hover:text-white transition-all shadow-xl shadow-black/20"
        >
          <Plus className="w-4 h-4" />
          Initialize Node
        </button>
      </div>

      <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-8">
        {workflows.map((w) => (
          <div key={w.id} className="p-8 glass-panel rounded-[2.5rem] shadow-xl hover:border-accent-blue/30 transition-all duration-500 group flex flex-col relative overflow-hidden">
            <div className="absolute top-0 right-0 p-8 opacity-5 group-hover:opacity-10 transition-opacity">
              <Zap className="w-24 h-24 text-accent-blue" />
            </div>

            <div className="flex items-start justify-between mb-8 relative z-10">
              <div className="p-4 bg-white/5 rounded-2xl border border-white/10 group-hover:bg-accent-blue/10 transition-colors">
                <Zap className={cn("w-6 h-6", w.status === 'completed' ? "text-green-400" : "text-accent-blue")} />
              </div>
              <div className={cn(
                "px-3 py-1.5 text-[10px] font-black uppercase tracking-widest rounded-full border",
                w.status === 'completed' ? "bg-green-400/10 text-green-400 border-green-400/20" : "bg-white/5 text-text-dim border-white/10"
              )}>
                {w.status}
              </div>
            </div>
            
            <h3 className="font-bold text-xl text-white tracking-tight leading-tight group-hover:text-accent-blue transition-colors relative z-10">{w.name}</h3>
            <p className="text-sm text-text-dim mt-3 line-clamp-2 flex-1 leading-relaxed relative z-10">{w.description}</p>
            
            <div className="mt-8 flex items-center justify-between pt-8 border-t border-white/5 relative z-10">
              <div className="flex items-center gap-2">
                <div className="w-2 h-2 rounded-full bg-accent-blue neon-border-blue" />
                <span className="text-[10px] text-text-dim font-black uppercase tracking-widest">Active ID: {w.id.slice(0, 4)}</span>
              </div>
              <button className="text-[10px] font-black uppercase tracking-widest text-white hover:text-accent-blue transition-colors">Adjust Flow</button>
            </div>
          </div>
        ))}

        {workflows.length === 0 && (
          <div 
            onClick={onAdd}
            className="p-8 border-2 border-dashed border-white/5 rounded-[2.5rem] flex flex-col items-center justify-center gap-4 text-text-dim hover:bg-white/[0.02] hover:border-accent-blue/30 transition-all cursor-pointer group h-64"
          >
            <Plus className="w-12 h-12 opacity-20 group-hover:text-accent-blue group-hover:opacity-100 transition-all" />
            <p className="text-[10px] font-black uppercase tracking-widest">No active nodes. Begin construction.</p>
          </div>
        )}
      </div>
    </div>
  );
}

function CalendarPlaceholder() {
  return (
    <div className="h-[600px] flex items-center justify-center glass-panel rounded-[3rem] p-12 text-center bg-white/[0.01]">
      <div className="max-w-md">
        <div className="w-20 h-20 bg-accent-blue/5 rounded-3xl flex items-center justify-center mx-auto mb-8 border border-accent-blue/10">
          <History className="w-10 h-10 text-accent-blue neon-glow-blue opacity-50" />
        </div>
        <h2 className="text-2xl font-black text-white tracking-tight italic mb-4">Neural Scheduling</h2>
        <p className="text-text-dim text-sm leading-relaxed max-w-sm mx-auto">
          Integrate your neural data streams to allow <span className="text-white">AutoTask AI</span> to plan your existence based on learned biological and professional behaviors. <span className="text-accent-blue">Sync pending.</span>
        </p>
      </div>
    </div>
  );
}

function ReportsPlaceholder() {
  return (
    <div className="p-8 bg-black text-white rounded-3xl">
      <h2 className="text-3xl font-bold mb-4 tracking-tight italic font-serif">Productivity Reports</h2>
      <p className="text-zinc-400 mb-8 max-w-xl text-lg">Detailed analysis of your time investment and automation ROI. Generated every Monday by Gemini.</p>
      <div className="grid grid-cols-3 gap-4">
        {[1, 2, 3].map(i => <div key={i} className="h-32 bg-zinc-900 rounded-xl border border-zinc-800" />)}
      </div>
    </div>
  );
}

function HistoryPlaceholder() {
  return (
    <div className="glass-panel rounded-[2.5rem] overflow-hidden">
      <div className="p-8 border-b border-white/5 bg-white/[0.02]">
        <h2 className="text-xl font-black text-white tracking-tight italic">Activity Command Center</h2>
        <p className="text-[10px] text-text-dim uppercase tracking-widest font-black mt-1">Real-time telemetry and execution logs</p>
      </div>
      <div className="overflow-x-auto">
        <table className="w-full text-left text-sm">
          <thead>
            <tr className="bg-white/[0.02] text-text-dim uppercase text-[10px] font-black tracking-[0.2em] border-b border-white/5">
              <th className="px-8 py-6">Timestamp</th>
              <th className="px-8 py-6">Operational Node</th>
              <th className="px-8 py-6">Telemetry Result</th>
              <th className="px-8 py-6">Status</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-white/5">
            {[1, 2, 3, 4, 5].map(i => (
              <tr key={i} className="hover:bg-white/[0.03] transition-colors group">
                <td className="px-8 py-6 font-mono text-[10px] text-zinc-500 group-hover:text-accent-blue transition-colors">2026-04-1{i} 14:2{i}:33</td>
                <td className="px-8 py-6 font-bold text-white tracking-tight">CRM Data Pipeline Matrix</td>
                <td className="px-8 py-6 text-text-dim italic">Synthesized 1,24{i} data structures</td>
                <td className="px-8 py-6">
                  <span className="px-3 py-1 bg-green-400/10 text-green-400 border border-green-400/20 font-black text-[9px] uppercase tracking-widest rounded-full">Nominal</span>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}

function SettingsPlaceholder() {
  return (
    <div className="max-w-3xl space-y-12">
      <div>
        <h2 className="text-3xl font-black text-white tracking-tight italic">Core Protocols</h2>
        <p className="text-base text-text-dim mt-2">Manage your system preferences and neural link security.</p>
      </div>
      <div className="space-y-4">
        {[
          { title: 'Autonomous Execution', desc: 'Allow AI Core to plan and deploy task nodes without manual verification.' },
          { title: 'Neural Feedback Loop', desc: 'Active learning from real-time operational overrides.' },
          { title: 'Stealth Mode', desc: 'Minimize telemetry signatures during background executions.' },
        ].map((setting) => (
          <div key={setting.title} className="flex items-center justify-between p-8 glass-panel rounded-[2rem] group hover:border-accent-blue/30 transition-all duration-300">
            <div className="max-w-md">
              <h4 className="font-bold text-white text-lg tracking-tight group-hover:text-accent-blue transition-colors">{setting.title}</h4>
              <p className="text-sm text-text-dim mt-1 leading-relaxed">{setting.desc}</p>
            </div>
            <div className="w-14 h-8 bg-zinc-800 rounded-full cursor-pointer p-1.5 border border-white/5 ring-1 ring-white/10">
              <div className="w-5 h-5 bg-accent-blue rounded-full shadow-[0_0_10px_#00D1FF]" />
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}
