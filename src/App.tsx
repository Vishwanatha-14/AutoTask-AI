import React, { useState, useEffect } from 'react';
import { Sidebar } from './components/Sidebar';
import { Header } from './components/Header';
import { Dashboard } from './components/Dashboard';
import { AgentControlBar } from './components/AgentControlBar';
import { WorkflowApprovalStudio } from './components/WorkflowApprovalStudio';
import { RealTimeEventStream } from './components/RealTimeEventStream';
import { AuditLogViewer } from './components/AuditLogViewer';
import { PrivacySettingsView } from './components/PrivacySettingsView';
import { ReportViewer } from './components/ReportViewer';
import { agentApi, AgentStatus, connectAgentWebSocket, agentWebSocket } from './services/agentApi';
import { auth, googleProvider, formatAuthError } from './firebase';
import { 
  onAuthStateChanged, 
  signInWithPopup, 
  signOut, 
  User 
} from 'firebase/auth';
import { AlertTriangle, X } from 'lucide-react';

export default function App() {
  const [user, setUser] = useState<User | null>(null);
  const [isAuthReady, setIsAuthReady] = useState(false);
  const [isAuthenticating, setIsAuthenticating] = useState(false);
  const [authError, setAuthError] = useState<string | null>(null);
  const [activeTab, setActiveTab] = useState('dashboard');
  const [agentStatus, setAgentStatus] = useState<AgentStatus>({
    state: 'idle',
    emergency_stop: false,
    pause_learning: false,
    active_workflow_id: null,
    events_captured_count: 0,
    detected_workflows_count: 0,
    approved_workflows_count: 0,
    executions_completed_count: 0,
    executions_failed_count: 0
  });
  const [wsConnected, setWsConnected] = useState(agentWebSocket.getConnected());

  const fetchAgentStatus = async () => {
    try {
      const status = await agentApi.getStatus();
      setAgentStatus(status);
    } catch (err) {
      console.warn('Failed to fetch agent status:', err);
    }
  };

  useEffect(() => {
    void fetch('/api/auth/session', { credentials: 'same-origin' })
      .then(() => fetchAgentStatus())
      .catch(() => fetchAgentStatus());

    // Track WebSocket connection state
    const unsubConn = agentWebSocket.onConnectionStateChange((connected) => {
      setWsConnected(connected);
    });

    // Connect WebSocket for live agent status updates
    const cleanupWs = connectAgentWebSocket((msg) => {
      if (msg.type === 'AGENT_STATUS_CHANGED' && msg.data) {
        setAgentStatus(prev => ({ ...prev, ...msg.data }));
      } else if (msg.type === 'EMERGENCY_STOP_TRIGGERED') {
        setAgentStatus(prev => ({ ...prev, emergency_stop: true, state: 'idle' }));
      } else if (['WORKFLOW_DETECTED', 'WORKFLOW_APPROVED', 'WORKFLOW_REJECTED', 'EXECUTION_STARTED', 'EXECUTION_COMPLETED', 'EXECUTION_FAILED'].includes(msg.type)) {
        fetchAgentStatus();
      }
    });

    return () => {
      unsubConn();
      cleanupWs();
    };
  }, []);

  useEffect(() => {
    const unsubscribe = onAuthStateChanged(auth, (u) => {
      setUser(u);
      setIsAuthReady(true);
    });
    return () => unsubscribe();
  }, []);

  const handleLogin = async () => {
    if (isAuthenticating) return;
    setIsAuthenticating(true);
    setAuthError(null);
    try {
      await signInWithPopup(auth, googleProvider);
    } catch (error: any) {
      console.error('Login failed:', error);
      const message = formatAuthError(error);
      setAuthError(message);
    } finally {
      setIsAuthenticating(false);
    }
  };

  const handleLogout = async () => {
    try {
      await signOut(auth);
      setAuthError(null);
    } catch (error: any) {
      console.error('Sign out error:', error);
    }
  };

  if (!isAuthReady) {
    return (
      <div className="h-screen flex items-center justify-center bg-zinc-900 font-sans">
        <div className="flex flex-col items-center gap-4">
          <div className="w-10 h-10 border-2 border-accent-blue border-t-transparent rounded-full animate-spin" />
          <p className="text-text-dim font-medium uppercase tracking-widest text-xs">Initializing AutoTask AI Agent Core...</p>
        </div>
      </div>
    );
  }

  const renderContent = () => {
    switch (activeTab) {
      case 'dashboard':
        return <Dashboard onReviewAutomations={() => setActiveTab('workflows')} />;
      case 'workflows':
        return <WorkflowApprovalStudio />;
      case 'stream':
        return <RealTimeEventStream />;
      case 'audit':
        return <AuditLogViewer />;
      case 'reports':
        return <ReportViewer />;
      case 'settings':
        return <PrivacySettingsView />;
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
        isAuthenticating={isAuthenticating}
      />
      
      <main className="flex-1 flex flex-col overflow-hidden">
        <Header 
          user={user} 
          welcomeText="AutoTask AI is monitoring desktop interactions and discovering task patterns." 
          onAddNew={() => setActiveTab('workflows')} 
          onLogin={handleLogin}
          isAuthenticating={isAuthenticating}
        />
        
        <div className="flex-1 overflow-y-auto p-8 space-y-8">
          <div className="max-w-7xl mx-auto space-y-8">
            {authError && (
              <div className="bg-red-500/10 border border-red-500/30 text-red-300 p-4 rounded-2xl flex items-start justify-between gap-4 animate-in fade-in slide-in-from-top-2 duration-200">
                <div className="flex items-start gap-3">
                  <AlertTriangle className="w-5 h-5 text-red-400 shrink-0 mt-0.5" />
                  <div>
                    <p className="text-xs font-bold text-red-200 uppercase tracking-widest mb-0.5">Authentication Issue</p>
                    <p className="text-xs text-red-300/90 leading-relaxed">{authError}</p>
                  </div>
                </div>
                <button 
                  onClick={() => setAuthError(null)}
                  className="p-1 text-red-400 hover:text-red-200 hover:bg-red-500/20 rounded-lg transition-colors"
                  aria-label="Dismiss error"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>
            )}

            <AgentControlBar 
              status={agentStatus} 
              wsConnected={wsConnected} 
              onRefresh={fetchAgentStatus} 
            />
            {renderContent()}
          </div>
        </div>
      </main>
    </div>
  );
}
