import React, { useState } from 'react';
import { X, Save, Plus, ArrowRight, Settings2 } from 'lucide-react';
import { motion } from 'motion/react';
import { Workflow, WorkflowStep } from '../types';

interface WorkflowBuilderProps {
  onSave: (workflow: Partial<Workflow>) => void;
  onClose: () => void;
}

const STEP_TYPES = [
  { id: 'data_entry', label: 'Data Entry', description: 'Automate forms and spreadsheets' },
  { id: 'scheduling', label: 'Scheduling', description: 'Manage calendar and meetings' },
  { id: 'report_gen', label: 'Report Generation', description: 'Create summaries and charts' },
  { id: 'ai_analysis', label: 'AI Review', description: 'Use Gemini to verify data quality' },
];

export function WorkflowBuilder({ onSave, onClose }: WorkflowBuilderProps) {
  const [name, setName] = useState('');
  const [description, setDescription] = useState('');
  const [steps, setSteps] = useState<WorkflowStep[]>([]);

  const addStep = (type: any) => {
    const newStep: WorkflowStep = {
      id: Math.random().toString(36).substr(2, 9),
      type: type.id,
      config: {},
      order: steps.length,
    };
    setSteps([...steps, newStep]);
  };

  return (
    <div className="fixed inset-0 bg-black/60 backdrop-blur-md z-50 flex items-center justify-center p-6">
      <div className="glass-panel w-full max-w-4xl max-h-[90vh] rounded-[2.5rem] overflow-hidden flex flex-col shadow-2xl animate-in zoom-in-95 duration-300">
        <div className="p-8 border-b border-white/5 flex items-center justify-between bg-white/[0.02]">
          <div>
            <h2 className="text-2xl font-black text-white tracking-tight italic">Design Automation</h2>
            <p className="text-[10px] text-text-dim uppercase tracking-widest font-black mt-1">Surgical precision workflow architect</p>
          </div>
          <button onClick={onClose} className="p-3 hover:bg-white/5 rounded-2xl text-text-dim hover:text-white transition-all">
            <X className="w-5 h-5" />
          </button>
        </div>

        <div className="flex-1 overflow-y-auto p-10 grid grid-cols-1 md:grid-cols-2 gap-16">
          <div className="space-y-10">
            <div className="space-y-6">
              <label className="text-[10px] font-black uppercase tracking-widest text-accent-blue">Primary Configuration</label>
              <div className="space-y-4">
                <input
                  type="text"
                  placeholder="Workflow Identifier"
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  className="w-full px-5 py-4 bg-white/5 border border-white/10 rounded-2xl text-white placeholder:text-zinc-600 focus:outline-none focus:ring-1 focus:ring-accent-blue/50 transition-all"
                />
                <textarea
                  placeholder="Functional description and AI core instructions..."
                  value={description}
                  onChange={(e) => setDescription(e.target.value)}
                  className="w-full px-5 py-4 bg-white/5 border border-white/10 rounded-2xl text-white placeholder:text-zinc-600 focus:outline-none focus:ring-1 focus:ring-accent-blue/50 h-32 resize-none transition-all"
                />
              </div>
            </div>

            <div className="space-y-6">
              <label className="text-[10px] font-black uppercase tracking-widest text-accent-blue">Module Selection</label>
              <div className="grid grid-cols-1 gap-3">
                {STEP_TYPES.map((type) => (
                  <button
                    key={type.id}
                    onClick={() => addStep(type)}
                    className="flex text-left p-4 bg-white/[0.02] border border-white/5 rounded-2xl hover:border-accent-blue/50 hover:bg-white/[0.05] transition-all group relative overflow-hidden"
                  >
                    <div className="flex-1 pr-8 relative z-10">
                      <p className="text-sm font-bold text-white group-hover:text-accent-blue transition-colors">{type.label}</p>
                      <p className="text-[10px] text-text-dim mt-0.5">{type.description}</p>
                    </div>
                    <Plus className="w-4 h-4 text-zinc-600 absolute right-4 top-1/2 -translate-y-1/2 group-hover:text-accent-blue transition-colors" />
                  </button>
                ))}
              </div>
            </div>
          </div>

          <div className="space-y-10">
            <label className="text-[10px] font-black uppercase tracking-widest text-accent-blue flex items-center justify-between">
              Sequence Matrix
              {steps.length > 0 && <span className="bg-accent-blue/10 text-accent-blue px-3 py-1 rounded-full border border-accent-blue/20">{steps.length} Nodes</span>}
            </label>
            
            <div className="space-y-4 relative">
              {steps.length === 0 ? (
                <div className="h-64 flex flex-col items-center justify-center border-2 border-dashed border-white/5 rounded-[2rem] text-zinc-700 bg-white/[0.01]">
                  <Plus className="w-10 h-10 mb-3 opacity-20" />
                  <p className="text-[10px] font-black uppercase tracking-widest opacity-40 leading-relaxed max-w-[150px] text-center">Architect your node sequence to begin</p>
                </div>
              ) : (
                <div className="space-y-3 relative before:absolute before:left-6 before:top-8 before:bottom-8 before:w-px before:bg-white/5">
                  {steps.map((step, idx) => (
                    <motion.div 
                      layout
                      initial={{ x: -20, opacity: 0 }}
                      animate={{ x: 0, opacity: 1 }}
                      key={step.id} 
                      className="flex items-center gap-6 group relative z-10"
                    >
                      <div className="w-12 h-12 rounded-2xl bg-zinc-900 border border-white/10 text-accent-blue text-xs font-black flex items-center justify-center flex-shrink-0 shadow-lg group-hover:border-accent-blue transition-colors">
                        {idx + 1}
                      </div>
                      <div className="flex-1 p-5 bg-white/5 border border-white/5 rounded-2xl flex items-center justify-between group-hover:bg-white/[0.08] transition-all">
                        <span className="text-sm font-bold text-white capitalize tracking-tight tracking-wider">{step.type.replace('_', ' ')}</span>
                        <Settings2 className="w-4 h-4 text-zinc-500 cursor-pointer hover:text-accent-blue transition-colors" />
                      </div>
                    </motion.div>
                  ))}
                </div>
              )}
            </div>
          </div>
        </div>

        <div className="p-8 border-t border-white/5 bg-white/[0.02] flex justify-end items-center gap-8">
          <button onClick={onClose} className="text-[10px] font-black uppercase tracking-widest text-text-dim hover:text-white transition-colors">Abort Mission</button>
          <button 
            disabled={!name || steps.length === 0}
            onClick={() => onSave({ name, description, steps })}
            className="flex items-center gap-3 px-10 py-4 bg-accent-blue text-bg-dark rounded-2xl text-[10px] font-black uppercase tracking-[0.2em] hover:brightness-110 disabled:opacity-20 disabled:cursor-not-allowed transition-all shadow-xl shadow-accent-blue/20"
          >
            <Save className="w-4 h-4" />
            Commit Workflow
          </button>
        </div>
      </div>
    </div>
  );
}
