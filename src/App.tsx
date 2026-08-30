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
import { auth, googleProvider } from './firebase';
import { 
  onAuthStateChanged, 
  signInWithPopup, 
  signOut, 
  User 
} from 'firebase/auth';

export default function App() {
  const [user, setUser] = useState<User | null>(null);
  const [isAuthReady, setIsAuthReady] = useState(false);
  const [activeTab, setActiveTab] = useState('dashboard');
  const [agentStatus, setAgentStatus] = useState<AgentStatus>({
    state: 'idle',
    emergency_stop: false,
    pause_learning: false,
    active_workflow_id: null,
    events_captured_count: 0,
    detected_workflows_count: 0,
    approved_workflows_count: 0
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
    fetchAgentStatus();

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
    try {
      await signInWithPopup(auth, googleProvider);
    } catch (error) {
      console.error('Login failed:', error);
    }
  };

  const handleLogout = () => signOut(auth);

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
        return <Dashboard />;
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
      />
      
      <main className="flex-1 flex flex-col overflow-hidden">
        <Header user={user} welcomeText="AutoTask AI is monitoring desktop interactions and discovering task patterns." onAddNew={() => setActiveTab('workflows')} onLogin={handleLogin} />
        
        <div className="flex-1 overflow-y-auto p-8 space-y-8">
          <div className="max-w-7xl mx-auto space-y-8">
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
