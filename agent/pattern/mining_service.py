import json
import logging
from typing import List
from agent.memory.database import get_connection
from agent.memory.workflow_memory import WorkflowMemory
from agent.pattern.sequence_miner import SequenceMiner
from agent.pattern.frequency_analyzer import FrequencyAnalyzer
from agent.llm.workflow_generator import WorkflowGenerator
from agent.memory.models import Workflow
from agent.api.websocket import ws_manager
from agent.control_state import control_state

logger = logging.getLogger("agent.pattern.mining_service")

class PatternMiningService:
    @staticmethod
    async def run_mining_cycle() -> List[Workflow]:
        """Fetches recent semantic events, mines patterns, generates workflows, and saves qualified candidates."""
        conn = get_connection()
        cursor = conn.cursor()
        try:
            cursor.execute("SELECT * FROM semantic_events ORDER BY timestamp ASC LIMIT 200")
            rows = cursor.fetchall()
            events = []
            for r in rows:
                events.append({
                    "id": r["id"],
                    "application": r["application"],
                    "window_title": r["window_title"],
                    "action_type": r["action_type"],
                    "element_name": r["element_name"],
                    "element_type": r["element_type"],
                    "context": json.loads(r["context_json"] or "{}")
                })

            if len(events) < 2:
                logger.info("Not enough semantic events captured yet for task mining.")
                return []

            # Mine raw action sequence patterns
            raw_patterns = SequenceMiner.mine_patterns(events, min_length=2, max_length=6, min_support=2)
            discovered_workflows: List[Workflow] = []

            for pat in raw_patterns:
                confidence = FrequencyAnalyzer.calculate_confidence(pat.count, len(pat.events))
                
                # Filter by suggestion threshold
                if FrequencyAnalyzer.qualifies_for_suggestion(confidence):
                    wf = await WorkflowGenerator.generate_workflow(pat)
                    
                    # Check if workflow already exists in memory
                    existing = WorkflowMemory.list_workflows()
                    duplicate = any(e.name == wf.name for e in existing)
                    
                    if not duplicate:
                        WorkflowMemory.save_workflow(wf)
                        discovered_workflows.append(wf)
                        control_state.detected_workflows += 1

                        # Broadcast WebSocket Event
                        await ws_manager.broadcast("WORKFLOW_DETECTED", {
                            "workflow_id": wf.id,
                            "name": wf.name,
                            "intent": wf.intent,
                            "confidence_score": wf.confidence_score,
                            "risk_level": wf.risk_level,
                            "steps_count": len(wf.steps)
                        })

            logger.info("Pattern mining cycle complete. Discovered %d new workflows.", len(discovered_workflows))
            return discovered_workflows
        finally:
            conn.close()
