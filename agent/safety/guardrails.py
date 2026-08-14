import logging
from typing import Tuple, Dict, Any, Optional
from agent.memory.models import Workflow, WorkflowStep
from agent.config import settings
from agent.control_state import control_state
from agent.observer.privacy_filter import PrivacyFilter
from agent.safety.audit_logger import AuditLogger

logger = logging.getLogger("agent.safety.guardrails")

class ExecutionGuardrails:
    @staticmethod
    def validate_workflow_execution(workflow: Workflow, user_override: bool = False) -> Tuple[bool, str]:
        """Validates if a workflow is safe and authorized to execute."""
        
        # 1. Emergency Killswitch Check
        if control_state.emergency_stop:
            AuditLogger.log_event("EXECUTION_BLOCKED", "Guardrails", {"workflow_id": workflow.id, "reason": "Emergency Stop engaged"}, severity="critical")
            return False, "Execution blocked: Emergency Killswitch is currently engaged."

        # 2. Agent Paused Check
        if control_state.state == "paused":
            AuditLogger.log_event("EXECUTION_BLOCKED", "Guardrails", {"workflow_id": workflow.id, "reason": "Agent is paused"}, severity="warning")
            return False, "Execution blocked: Agent is paused."

        # 3. Privacy Blocklist Check
        for step in workflow.steps:
            app_param = step.parameters.get("application", "")
            if PrivacyFilter.is_app_ignored(app_param) or PrivacyFilter.is_app_ignored(step.target_element):
                AuditLogger.log_event("EXECUTION_BLOCKED", "Guardrails", {"workflow_id": workflow.id, "target": step.target_element, "reason": "Privacy blocklist app target"}, severity="warning")
                return False, f"Execution blocked: Target application or element '{step.target_element}' is in privacy blocklist."

        # 4. User Approval & High Risk Check
        if workflow.approval_status != "approved":
            AuditLogger.log_event("EXECUTION_BLOCKED", "Guardrails", {"workflow_id": workflow.id, "reason": f"Workflow is unapproved (status: {workflow.approval_status})"}, severity="warning")
            return False, f"Execution blocked: Workflow requires explicit user approval (current status: '{workflow.approval_status}'). High confidence alone does not authorize execution."

        if workflow.risk_level == "high" and not user_override:
            AuditLogger.log_event("EXECUTION_BLOCKED", "Guardrails", {"workflow_id": workflow.id, "reason": "High risk workflow requires manual user override"}, severity="warning")
            return False, "Execution blocked: High-risk workflows require explicit manual user override."

        return True, "Execution authorized: Workflow is approved and satisfies safety policy."

