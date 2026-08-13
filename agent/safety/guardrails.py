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
        if user_override:
            AuditLogger.log_event("EXECUTION_AUTHORIZED", "User", {"workflow_id": workflow.id, "method": "Manual User Override"}, severity="info")
            return True, "Execution authorized via direct manual user trigger."

        if workflow.risk_level == "high":
            AuditLogger.log_event("EXECUTION_BLOCKED", "Guardrails", {"workflow_id": workflow.id, "reason": "High risk workflow requires manual user approval"}, severity="warning")
            return False, "Execution blocked: High-risk workflows require explicit manual user approval."

        if workflow.approval_status == "approved":
            return True, "Execution authorized: Workflow is approved."

        # Auto-Execution Rule: Confidence >= 0.95 and Risk == Low
        if (
            workflow.confidence_score >= settings.threshold_auto_execute and
            workflow.risk_level == "low" and
            workflow.approval_status != "rejected"
        ):
            AuditLogger.log_event("AUTO_EXECUTION_AUTHORIZED", "System", {"workflow_id": workflow.id, "confidence": workflow.confidence_score}, severity="info")
            return True, "Execution authorized: High confidence low-risk auto-execution."

        return False, f"Execution blocked: Workflow approval status is '{workflow.approval_status}' with confidence {workflow.confidence_score:.2f}."
