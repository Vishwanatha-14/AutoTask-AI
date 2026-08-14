"""
Step Executor for Phase 6 Execution Engine.
Resolves dynamic workflow variables, enforces safety schemas, and executes single workflow steps.
"""
import re
import uuid
import logging
from datetime import datetime
from typing import Dict, Any, Optional, Union
from dataclasses import dataclass, field, asdict

from agent.execution.action_registry import (
    action_registry,
    ActionRegistry,
    ExecutionEngineError,
    UnsupportedActionError,
    InvalidParameterError,
    SecurityViolationError
)
from agent.execution.ui_automator import ui_automator, UIAutomator, AutomatorResult
from agent.control_state import control_state

logger = logging.getLogger("agent.execution.step_executor")


@dataclass
class StepExecutionResult:
    """Standardized result of a single executed workflow step."""
    id: str = field(default_factory=lambda: f"step_res_{uuid.uuid4().hex[:8]}")
    execution_id: Optional[str] = None
    step_id: str = ""
    step_order: int = 1
    action_name: str = ""
    target_element: Optional[str] = None
    parameters_used: Dict[str, Any] = field(default_factory=dict)
    status: str = "simulated"  # "success", "simulated", "failed"
    simulated: bool = True
    error_message: Optional[str] = None
    detail: str = ""
    duration_ms: float = 0.0
    timestamp: str = field(default_factory=lambda: datetime.utcnow().isoformat())

    def to_dict(self) -> Dict[str, Any]:
        return asdict(self)


class StepExecutor:
    """
    Validates, prepares, and executes a single workflow step deterministically.
    Resolves dynamic variables and enforces Action Registry authorization.
    """

    def __init__(self, registry: Optional[ActionRegistry] = None, automator: Optional[UIAutomator] = None):
        self.registry = registry or action_registry
        self.automator = automator or ui_automator

    @staticmethod
    def resolve_variables_in_string(text: str, variables: Dict[str, Any]) -> str:
        """Substitutes {{variable_name}} placeholders with provided variable values."""
        if not text or not isinstance(text, str):
            return text

        pattern = re.compile(r"\{\{\s*([a-zA-Z0-9_-]+)\s*\}\}")

        def replacer(match):
            var_name = match.group(1)
            if var_name in variables:
                return str(variables[var_name])
            # Check case-insensitive match
            for k, v in variables.items():
                if k.lower() == var_name.lower():
                    return str(v)
            # Leave placeholder as-is if variable not supplied
            return match.group(0)

        return pattern.sub(replacer, text)

    @classmethod
    def resolve_variables_in_value(cls, value: Any, variables: Dict[str, Any]) -> Any:
        """Recursively resolves dynamic variables across nested strings, dicts, and lists."""
        if not variables:
            return value

        if isinstance(value, str):
            return cls.resolve_variables_in_string(value, variables)
        elif isinstance(value, dict):
            return {k: cls.resolve_variables_in_value(v, variables) for k, v in value.items()}
        elif isinstance(value, list):
            return [cls.resolve_variables_in_value(item, variables) for item in value]
        else:
            return value

    def execute_step(
        self,
        step: Any,
        variables: Optional[Dict[str, Any]] = None,
        execution_id: Optional[str] = None,
        simulation_mode: Optional[bool] = None
    ) -> StepExecutionResult:
        """
        Executes a single step.
        - step: WorkflowStep model, PlannedStep model, or dictionary.
        - variables: Dictionary of runtime variable bindings.
        - execution_id: ID of the parent workflow execution.
        - simulation_mode: Optional boolean flag to force simulation (True) or native execution (False).
        """
        if variables is None:
            variables = {}

        # 1. Normalize step attributes
        if hasattr(step, "action_name"):
            action_name = getattr(step, "action_name")
            target_element = getattr(step, "target_element", None)
            parameters = getattr(step, "parameters", {}) or {}
            step_order = getattr(step, "step_order", 1)
            step_id = getattr(step, "id", None) or f"step_{step_order}"
        elif isinstance(step, dict):
            action_name = step.get("action_name", "")
            target_element = step.get("target_element")
            parameters = step.get("parameters", {}) or {}
            step_order = step.get("step_order", 1)
            step_id = step.get("id") or f"step_{step_order}"
        else:
            return StepExecutionResult(
                execution_id=execution_id,
                step_id="unknown",
                step_order=1,
                action_name="unknown",
                status="failed",
                simulated=False,
                error_message="Invalid step object provided.",
                detail="Step must be a WorkflowStep, PlannedStep, or dict."
            )

        # 2. Check Emergency Killswitch
        if control_state.emergency_stop:
            return StepExecutionResult(
                execution_id=execution_id,
                step_id=step_id,
                step_order=step_order,
                action_name=action_name,
                target_element=target_element,
                status="failed",
                simulated=False,
                error_message="Execution blocked: Emergency Killswitch is engaged.",
                detail="Emergency stop active."
            )

        # 3. Resolve dynamic variables in target_element and parameters
        resolved_target = self.resolve_variables_in_value(target_element, variables)
        resolved_params = self.resolve_variables_in_value(parameters, variables)

        # 4. Validate through Action Registry
        try:
            canon_action, action_def = self.registry.validate_action(
                raw_action=action_name,
                target_element=resolved_target,
                parameters=resolved_params
            )
        except ExecutionEngineError as e:
            logger.warning("Step validation failed for action '%s': %s", action_name, e)
            return StepExecutionResult(
                execution_id=execution_id,
                step_id=step_id,
                step_order=step_order,
                action_name=action_name,
                target_element=resolved_target,
                parameters_used=resolved_params,
                status="failed",
                simulated=False,
                error_message=str(e),
                detail=f"Validation error: {str(e)}"
            )

        # 5. Dispatch to UI Automator with mode selection
        automator = self.automator
        if simulation_mode is True:
            automator = UIAutomator(force_simulation=True)
        elif simulation_mode is False:
            automator = UIAutomator(force_simulation=False)

        auto_res: AutomatorResult = automator.execute(
            action_name=canon_action,
            target_element=resolved_target,
            parameters=resolved_params
        )

        return StepExecutionResult(
            execution_id=execution_id,
            step_id=step_id,
            step_order=step_order,
            action_name=canon_action,
            target_element=resolved_target,
            parameters_used=auto_res.parameters,
            status=auto_res.status,
            simulated=auto_res.simulated,
            error_message=auto_res.error,
            detail=auto_res.detail,
            duration_ms=auto_res.duration_ms
        )


# Singleton instance
step_executor = StepExecutor()
