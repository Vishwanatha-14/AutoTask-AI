import React, { useState, useEffect } from 'react';
import { Workflow, WorkflowExecutionResult, agentApi, connectAgentWebSocket } from '@/services/agentApi';
import { 
  Cpu, 
  CheckCircle2, 
  XCircle, 
  Play, 
  Sparkles, 
  AlertTriangle, 
  ShieldCheck, 
  Eye, 
  Layers, 
  ArrowRight,
  Clock,
  RefreshCw,
  Trash2
} from 'lucide-react';
import { motion, AnimatePresence } from 'motion/react';
import { cn } from '@/lib/utils';

// Natural-Language Workflow Creation UI. Requests flow through the
// planner -> structured workflow -> Action Registry -> application
// resolution -> security -> approval -> execution -> verification path,
// and every created workflow still requires explicit approval.
const WRITE_WORKFLOW_UI_ENABLED = true;

export function WorkflowApprovalStudio() {
  const [workflows, setWorkflows] = useState<Workflow[]>([]);
  const [filter, setFilter] = useState<'all' | 'pending' | 'approved' | 'rejected'>('all');
  const [loading, setLoading] = useState(false);
  const [mining, setMining] = useState(false);
  const [inspectWorkflow, setInspectWorkflow] = useState<Workflow | null>(null);
  const [executingId, setExecutingId] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [instruction, setInstruction] = useState('');
  const [authoring, setAuthoring] = useState(false);
  const [removalTarget, setRemovalTarget] = useState<Workflow | null>(null);
  const [removingId, setRemovingId] = useState<string | null>(null);
  const [successMessage, setSuccessMessage] = useState<string | null>(null);
  const [draftWorkflow, setDraftWorkflow] = useState<Workflow | null>(null);
  const [savingDraft, setSavingDraft] = useState(false);
  const [executionResult, setExecutionResult] = useState<WorkflowExecutionResult | null>(null);

  const fetchWorkflows = async () => {
    setLoading(true);
    setActionError(null);
    try {
      const data = await agentApi.listWorkflows(filter === 'all' ? undefined : filter);
      setWorkflows(data);
    } catch (err: any) {
      console.error('Failed to fetch workflows:', err);
      setActionError(err.message || 'Failed to load workflows.');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    fetchWorkflows();

    const unsub = connectAgentWebSocket((msg) => {
      if (['WORKFLOW_DETECTED', 'WORKFLOW_APPROVED', 'WORKFLOW_REJECTED', 'WORKFLOW_REMOVED', 'EXECUTION_STARTED', 'EXECUTION_COMPLETED', 'EXECUTION_FAILED'].includes(msg.type)) {
        // Silently refresh list from backend
        agentApi.listWorkflows(filter === 'all' ? undefined : filter)
          .then(setWorkflows)
          .catch(console.warn);
      }
    });

    return unsub;
  }, [filter]);

  const handleMineWorkflows = async () => {
    setMining(true);
    setActionError(null);
    try {
      await agentApi.mineWorkflows();
      await fetchWorkflows();
    } catch (err: any) {
      console.error('Task mining failed:', err);
      setActionError(err.message || 'Task mining cycle failed.');
    } finally {
      setMining(false);
    }
  };

  const handleCreateWorkflow = async () => {
    setAuthoring(true);
    setActionError(null);
    setDraftWorkflow(null);
    try {
      const draft = await agentApi.previewWorkflowFromInstruction(instruction);
      setDraftWorkflow(draft);
    } catch (err: any) {
      const message = err.code === 'AI_UNAVAILABLE'
        ? 'AI planning is temporarily unavailable. Check your Gemini configuration.'
        : err.code === 'UNSAFE_REQUEST'
        ? 'This workflow was blocked by AutoTask AI security policy.'
        : err.code === 'UNSUPPORTED_REQUEST'
        ? 'I understand the request, but this action is not currently supported.'
        : err.message || 'The workflow instruction could not be converted into a valid plan.';
      setActionError(message);
    } finally {
      setAuthoring(false);
    }
  };

  const handleSaveWorkflow = async () => {
    if (!draftWorkflow) return;
    setSavingDraft(true);
    setActionError(null);
    try {
      const savedWorkflow = await agentApi.saveWorkflowDraft(draftWorkflow);
      setDraftWorkflow(null);
      setInstruction('');
      setFilter('all');
      setSuccessMessage(`Workflow "${savedWorkflow.name}" saved and is awaiting approval.`);
      window.setTimeout(() => setSuccessMessage(null), 3500);
      try {
        setWorkflows(await agentApi.listWorkflows());
      } catch (err: any) {
        setActionError(`Workflow saved, but the workflow list could not be refreshed: ${err.message || 'Unknown error'}`);
      }
    } catch (err: any) {
      setActionError(err.message || 'Unable to save the workflow. Please try again.');
    } finally {
      setSavingDraft(false);
    }
  };

  const handleApprove = async (id: string) => {
    setActionError(null);
    try {
      await agentApi.approveWorkflow(id);
      await fetchWorkflows();
    } catch (err: any) {
      console.error('Failed to approve workflow:', err);
      setActionError(err.message || 'Failed to approve workflow.');
    }
  };

  const handleReject = async (id: string) => {
    setActionError(null);
    try {
      await agentApi.rejectWorkflow(id);
      await fetchWorkflows();
    } catch (err: any) {
      console.error('Failed to reject workflow:', err);
      setActionError(err.message || 'Failed to reject workflow.');
    }
  };

  const handleExecute = async (id: string) => {
    setExecutingId(id);
    setActionError(null);
    setExecutionResult(null);
    try {
      const result = await agentApi.executeWorkflow(id);
      setExecutionResult(result);
      await fetchWorkflows();
    } catch (err: any) {
      console.error('Failed to execute workflow:', err);
      setExecutionResult(err.result || null);
      setActionError(err.message || 'Execution failed or blocked by guardrails.');
    } finally {
      setExecutingId(null);
    }
  };

  const handleRemove = async () => {
    if (!removalTarget) return;
    const workflow = removalTarget;
    setRemovingId(workflow.id);
    setActionError(null);
    try {
      await agentApi.deleteWorkflow(workflow.id);
      setWorkflows((current) => current.filter((item) => item.id !== workflow.id));
      setRemovalTarget(null);
      setSuccessMessage('Workflow removed successfully.');
      window.setTimeout(() => setSuccessMessage(null), 3500);
    } catch (err: any) {
      setActionError(err.message || 'Unable to remove workflow. Please try again.');
    } finally {
      setRemovingId(null);
    }
  };

  return (
    <div className="space-y-8 animate-in fade-in duration-500">
      {/* Header */}
      <div className="flex flex-col sm:flex-row items-start sm:items-center justify-between gap-4">
        <div>
          <h1 className="text-3xl font-black text-white tracking-tight uppercase">Workflow Approval Studio</h1>
          <p className="text-xs text-text-dim mt-1">Review mined desktop automation patterns and grant execution permissions.</p>
        </div>

        <button
          onClick={handleMineWorkflows}
          disabled={mining}
          className="flex items-center gap-3 px-6 py-3.5 bg-accent-blue/20 text-accent-blue border border-accent-blue/40 hover:bg-accent-blue/30 rounded-2xl text-xs font-black uppercase tracking-widest transition-all shadow-xl shadow-accent-blue/10 shrink-0"
        >
          <Sparkles className={cn("w-4 h-4", mining && "animate-spin")} />
          {mining ? "Mining Task Patterns..." : "Run Task Mining"}
        </button>
      </div>

      {WRITE_WORKFLOW_UI_ENABLED && (
        <div className="p-6 glass-panel rounded-[2rem] border border-accent-blue/20 space-y-4">
        <div>
          <h2 className="text-lg font-black text-white">Write a workflow</h2>
          <p className="text-xs text-text-dim mt-1">Describe a supported desktop task. Review the proposed steps before saving; saved workflows still require approval before they can run.</p>
        </div>
        <div className="flex flex-col lg:flex-row gap-3">
          <input
            value={instruction}
            onChange={(event) => {
              setInstruction(event.target.value);
              setDraftWorkflow(null);
            }}
            className="flex-1 px-4 py-3 rounded-xl bg-white/5 border border-white/10 text-sm text-white outline-none focus:border-accent-blue/50"
            placeholder="Describe the desktop task you want to automate"
          />
          <button
            onClick={handleCreateWorkflow}
            disabled={authoring || !instruction.trim()}
            className="px-6 py-3 bg-accent-blue/20 text-accent-blue border border-accent-blue/40 rounded-xl text-xs font-black uppercase tracking-widest disabled:opacity-40"
          >
            {authoring ? 'Generating...' : 'Generate Workflow'}
          </button>
        </div>
        <div className="flex flex-wrap items-center gap-2 text-xs">
          <span className="text-text-dim">Suggestion:</span>
          <button
            type="button"
            onClick={() => setInstruction('Open a browser and go to chess.com')}
            className="px-3 py-1.5 rounded-lg bg-accent-blue/10 border border-accent-blue/30 text-accent-blue hover:bg-accent-blue/20 transition-colors"
          >
            Open a browser and go to chess.com
          </button>
        </div>
        </div>
      )}

      {draftWorkflow && (
        <div className="p-6 glass-panel rounded-[2rem] border border-amber-400/20 space-y-4">
          <div>
            <h2 className="text-lg font-black text-white">Review proposed workflow</h2>
            <p className="text-xs text-text-dim mt-1">{draftWorkflow.name} · {draftWorkflow.steps.length} step(s) · Pending approval after save</p>
            <p className="text-[10px] text-text-dim mt-1 font-mono break-all">ID: {draftWorkflow.id}</p>
          </div>
          <div className="space-y-2">
            {draftWorkflow.steps.map((step, index) => (
              <div key={step.id || index} className="p-3 rounded-xl bg-white/[0.03] border border-white/5">
                <p className="text-xs font-bold text-white">{step.step_order}. {step.action_name} <span className="text-text-dim font-normal">— {step.target_element}</span></p>
                <pre className="mt-2 text-[10px] text-zinc-400 whitespace-pre-wrap break-words">{JSON.stringify(step.parameters, null, 2)}</pre>
              </div>
            ))}
          </div>
          <div className="flex justify-end gap-3">
            <button
              type="button"
              onClick={() => setDraftWorkflow(null)}
              disabled={savingDraft}
              className="px-5 py-2.5 bg-white/5 text-zinc-300 border border-white/10 hover:bg-white/10 rounded-xl text-xs font-black uppercase tracking-widest disabled:opacity-40"
            >
              Discard
            </button>
            <button
              type="button"
              onClick={handleSaveWorkflow}
              disabled={savingDraft}
              className="px-5 py-2.5 bg-accent-blue/20 text-accent-blue border border-accent-blue/40 hover:bg-accent-blue/30 rounded-xl text-xs font-black uppercase tracking-widest disabled:opacity-40"
            >
              {savingDraft ? 'Saving...' : 'Save Workflow'}
            </button>
          </div>
        </div>
      )}

      {actionError && (
        <div className="p-4 rounded-xl bg-red-500/10 border border-red-500/30 text-red-300 text-xs">{actionError}</div>
      )}

      {executionResult && (
        <div className={cn(
          "p-5 rounded-2xl border space-y-3",
          executionResult.execution_status === 'success'
            ? "bg-green-500/10 border-green-500/30 text-green-200"
            : "bg-amber-500/10 border-amber-500/30 text-amber-200"
        )}>
          <div>
            <h2 className="text-sm font-black uppercase tracking-wider">
              Execution {
                executionResult.execution_status === 'success'
                  ? 'Completed'
                  : executionResult.execution_status === 'failed'
                    ? 'Failed'
                    : executionResult.execution_status === 'aborted'
                      ? 'Aborted'
                      : executionResult.status
              }
            </h2>
            <p className="text-xs mt-1">{executionResult.message}</p>
            {executionResult.execution_id && <p className="text-[10px] mt-1 opacity-70">Execution ID: {executionResult.execution_id}</p>}
          </div>
          {executionResult.results?.map((result, index) => (
            <div key={result.step_id || index} className="text-xs border-t border-white/10 pt-2">
              <span className="font-bold">{result.step_order}. {result.action}</span>
              <span className="ml-2">{result.status}</span>
              {result.error?.message && <p className="text-red-200 mt-1">{result.error.message}</p>}
              {result.verification?.details && <p className="opacity-70 mt-1">{result.verification.details}</p>}
            </div>
          ))}
        </div>
      )}

      {successMessage && (
        <div className="p-4 rounded-xl bg-green-500/10 border border-green-500/30 text-green-300 text-xs">{successMessage}</div>
      )}

      {/* Filters */}
      <div className="flex items-center gap-3 border-b border-white/5 pb-4">
        {(['all', 'pending', 'approved', 'rejected'] as const).map((f) => (
          <button
            key={f}
            onClick={() => setFilter(f)}
            className={cn(
              "px-5 py-2.5 rounded-2xl text-xs font-black uppercase tracking-widest transition-all",
              filter === f
                ? "bg-white text-bg-dark shadow-lg"
                : "bg-white/5 text-text-dim hover:bg-white/10 hover:text-white"
            )}
          >
            {f}
          </button>
        ))}
      </div>

      {/* Workflow Grid */}
      {loading ? (
        <div className="p-16 text-center text-text-dim uppercase text-xs font-bold tracking-widest">
          Loading workflow repository...
        </div>
      ) : workflows.length === 0 ? (
        <div className="p-16 border-2 border-dashed border-white/5 rounded-[2.5rem] text-center space-y-4">
          <Cpu className="w-12 h-12 text-zinc-600 mx-auto" />
          <h3 className="text-lg font-bold text-white">No {filter !== 'all' ? filter : ''} workflows discovered yet</h3>
          <p className="text-xs text-text-dim max-w-md mx-auto">
            AutoTask AI learns from your active desktop interactions. Run a task mining cycle or continue working to generate automated workflows.
          </p>
          <button
            onClick={handleMineWorkflows}
            className="px-6 py-3 bg-white/10 text-white rounded-2xl text-xs font-bold hover:bg-white/20 transition-all"
          >
            Trigger Mining Cycle
          </button>
        </div>
      ) : (
        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-6">
          {workflows.map((wf) => (
            <motion.div
              key={wf.id}
              initial={{ opacity: 0, y: 15 }}
              animate={{ opacity: 1, y: 0 }}
              className="p-6 glass-panel rounded-[2rem] border border-white/10 hover:border-accent-blue/30 transition-all flex flex-col justify-between space-y-6 relative group overflow-hidden"
            >
              <div className="space-y-4">
                {/* Top Badges */}
                <div className="flex items-center justify-between gap-2">
                  <span className={cn(
                    "px-3 py-1 rounded-full text-[9px] font-black uppercase tracking-widest border",
                    wf.approval_status === 'approved' ? "bg-green-500/20 text-green-400 border-green-500/30" :
                    wf.approval_status === 'rejected' ? "bg-red-500/20 text-red-400 border-red-500/30" :
                    "bg-amber-500/20 text-amber-400 border-amber-500/30"
                  )}>
                    {wf.approval_status}
                  </span>

                  <div className="flex items-center gap-2">
                    <span className={cn(
                      "px-2.5 py-1 rounded-lg text-[9px] font-bold uppercase border",
                      wf.risk_level === 'high' ? "bg-red-500/10 text-red-400 border-red-500/20" :
                      wf.risk_level === 'medium' ? "bg-amber-500/10 text-amber-400 border-amber-500/20" :
                      "bg-green-500/10 text-green-400 border-green-500/20"
                    )}>
                      {wf.risk_level} risk
                    </span>

                    <span className="px-2.5 py-1 bg-accent-blue/10 text-accent-blue border border-accent-blue/20 rounded-lg text-[9px] font-bold">
                      {(wf.confidence_score * 100).toFixed(0)}% conf
                    </span>
                  </div>
                </div>

                {/* Title & Intent */}
                <div>
                  <h3 className="font-bold text-lg text-white group-hover:text-accent-blue transition-colors leading-snug">
                    {wf.name}
                  </h3>
                  <p className="text-xs text-text-dim mt-2 line-clamp-2 leading-relaxed">
                    {wf.intent}
                  </p>
                </div>

                {/* Metadata */}
                <div className="flex items-center justify-between text-[10px] text-zinc-400 pt-2 border-t border-white/5">
                  <span>Frequency: {wf.frequency}x observed</span>
                  <span>Steps: {wf.steps?.length || 0}</span>
                </div>
              </div>

              {/* Action Buttons */}
              <div className="space-y-2 pt-4 border-t border-white/5">
                <div className="flex items-center gap-2">
                  {wf.approval_status === 'pending' && (
                    <>
                      <button
                        onClick={() => handleApprove(wf.id)}
                        className="flex-1 flex items-center justify-center gap-1.5 py-2.5 bg-green-500/20 text-green-400 border border-green-500/30 hover:bg-green-500/30 rounded-xl text-[10px] font-black uppercase tracking-wider transition-all"
                      >
                        <CheckCircle2 className="w-3.5 h-3.5" /> Approve
                      </button>
                      <button
                        onClick={() => handleReject(wf.id)}
                        className="flex-1 flex items-center justify-center gap-1.5 py-2.5 bg-red-500/20 text-red-400 border border-red-500/30 hover:bg-red-500/30 rounded-xl text-[10px] font-black uppercase tracking-wider transition-all"
                      >
                        <XCircle className="w-3.5 h-3.5" /> Reject
                      </button>
                    </>
                  )}
                  <button
                    onClick={() => setInspectWorkflow(wf)}
                    className="p-2.5 bg-white/5 text-zinc-300 border border-white/10 hover:bg-white/10 rounded-xl transition-all"
                    title="Inspect Step Details"
                  >
                    <Eye className="w-4 h-4" />
                  </button>
                </div>

                <button
                  onClick={() => handleExecute(wf.id)}
                  disabled={executingId === wf.id || wf.approval_status !== 'approved'}
                  className="w-full flex items-center justify-center gap-2 py-3 bg-white text-bg-dark hover:bg-accent-blue hover:text-white rounded-xl text-[10px] font-black uppercase tracking-widest transition-all shadow-lg disabled:opacity-30 disabled:cursor-not-allowed"
                >
                  <Play className={cn("w-3.5 h-3.5", executingId === wf.id && "animate-spin")} />
                  {executingId === wf.id ? "Executing..." : wf.approval_status === 'approved' ? "Run Automation" : "Approve to Run"}
                </button>
                <button
                  onClick={() => setRemovalTarget(wf)}
                  disabled={removingId === wf.id}
                  className="w-full flex items-center justify-center gap-2 py-2.5 bg-red-500/5 text-red-300/80 border border-red-500/20 hover:bg-red-500/10 hover:text-red-200 rounded-xl text-[10px] font-black uppercase tracking-widest transition-all disabled:opacity-40"
                >
                  <Trash2 className="w-3.5 h-3.5" /> Remove
                </button>
              </div>
            </motion.div>
          ))}
        </div>
      )}

      {/* Inspector Modal */}
      <AnimatePresence>
        {removalTarget && (
          <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/80 backdrop-blur-sm p-6">
            <motion.div
              initial={{ opacity: 0, scale: 0.95 }}
              animate={{ opacity: 1, scale: 1 }}
              exit={{ opacity: 0, scale: 0.95 }}
              className="w-full max-w-md bg-zinc-900 border border-white/10 rounded-[2rem] p-7 shadow-2xl space-y-5"
            >
              <div>
                <h2 className="text-lg font-black text-white">Remove workflow?</h2>
                <p className="text-sm text-text-dim mt-2">Are you sure you want to remove <span className="text-white font-semibold">{removalTarget.name}</span>?</p>
                <p className="text-xs text-text-dim mt-2">This permanently deletes the workflow and any dependent triggers.</p>
              </div>
              <div className="flex justify-end gap-3">
                <button
                  onClick={() => setRemovalTarget(null)}
                  disabled={removingId !== null}
                  className="px-5 py-2.5 bg-white/5 text-zinc-300 border border-white/10 hover:bg-white/10 rounded-xl text-xs font-black uppercase tracking-widest disabled:opacity-40"
                >
                  Cancel
                </button>
                <button
                  onClick={handleRemove}
                  disabled={removingId !== null}
                  className="px-5 py-2.5 bg-red-500/20 text-red-300 border border-red-500/40 hover:bg-red-500/30 rounded-xl text-xs font-black uppercase tracking-widest disabled:opacity-40"
                >
                  {removingId ? 'Removing...' : 'Remove'}
                </button>
              </div>
            </motion.div>
          </div>
        )}

        {inspectWorkflow && (
          <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/80 backdrop-blur-sm p-6">
            <motion.div
              initial={{ opacity: 0, scale: 0.95 }}
              animate={{ opacity: 1, scale: 1 }}
              exit={{ opacity: 0, scale: 0.95 }}
              className="w-full max-w-2xl bg-zinc-900 border border-white/10 rounded-[2.5rem] p-8 shadow-2xl space-y-6 max-h-[85vh] overflow-y-auto"
            >
              <div className="flex items-start justify-between border-b border-white/10 pb-4">
                <div>
                  <h2 className="text-xl font-black text-white">{inspectWorkflow.name}</h2>
                  <p className="text-xs text-text-dim mt-1">{inspectWorkflow.intent}</p>
                </div>
                <button
                  onClick={() => setInspectWorkflow(null)}
                  className="p-2 bg-white/5 rounded-xl text-zinc-400 hover:text-white"
                >
                  <XCircle className="w-5 h-5" />
                </button>
              </div>

              <div className="space-y-4">
                <h3 className="text-xs font-black uppercase tracking-widest text-accent-blue">Step Execution Sequence</h3>
                <div className="space-y-3">
                  {inspectWorkflow.steps.map((s, idx) => (
                    <div key={s.id || idx} className="p-4 rounded-2xl bg-white/[0.03] border border-white/5 space-y-2">
                      <div className="flex items-center justify-between text-xs font-bold text-white">
                        <span className="flex items-center gap-2">
                          <span className="w-5 h-5 rounded-full bg-accent-blue/20 text-accent-blue flex items-center justify-center text-[10px]">
                            {s.step_order}
                          </span>
                          {s.action_name}
                        </span>
                        <span className="text-[10px] text-zinc-400 uppercase font-mono">{s.verification_type}</span>
                      </div>
                      <p className="text-xs text-zinc-300">Target: <span className="text-white font-medium">{s.target_element}</span></p>
                      {s.expected_result && (
                        <p className="text-[11px] text-text-dim">Expected Outcome: {s.expected_result}</p>
                      )}
                    </div>
                  ))}
                </div>
              </div>

              <div className="pt-4 border-t border-white/10 flex justify-end">
                <button
                  onClick={() => setInspectWorkflow(null)}
                  className="px-6 py-2.5 bg-white text-bg-dark rounded-xl text-xs font-black uppercase tracking-widest"
                >
                  Close Inspector
                </button>
              </div>
            </motion.div>
          </div>
        )}
      </AnimatePresence>
    </div>
  );
}
