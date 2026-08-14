"""
Workflow Generator Compatibility Facade
Delegates workflow generation directly to the consolidated Gemini AI Planner (agent.ai.planner).
"""
import logging
from typing import Optional, List, Dict, Any
from agent.memory.models import Workflow
from agent.pattern.sequence_miner import RawSequencePattern
from agent.ai.planner import GeminiPlanner

logger = logging.getLogger("agent.llm.workflow_generator")

# Consolidated default planner instance
_planner = GeminiPlanner()


class WorkflowGenerator:
    """
    Facade class preserving backward compatibility.
    All workflow planning and reasoning is routed through agent.ai.planner.GeminiPlanner.
    """

    @staticmethod
    async def generate_workflow(
        pattern: RawSequencePattern,
        observed_instances: Optional[List[List[Dict[str, Any]]]] = None
    ) -> Workflow:
        """Synthesizes a structured Workflow model from a raw event sequence pattern via GeminiPlanner."""
        return await _planner.plan_workflow_from_pattern(pattern, observed_instances)
