"""
Phase 6 Execution Engine Package
Deterministic, safe, observable UI automation with centralized action registry.
"""
from agent.execution.action_registry import (
    ActionRegistry,
    ActionDefinition,
    ExecutionEngineError,
    UnsupportedActionError,
    InvalidParameterError,
    SecurityViolationError,
    action_registry
)
from agent.execution.ui_automator import (
    UIAutomator,
    AutomatorResult,
    ui_automator
)
from agent.execution.step_executor import (
    StepExecutor,
    StepExecutionResult,
    step_executor
)

__all__ = [
    "ActionRegistry",
    "ActionDefinition",
    "ExecutionEngineError",
    "UnsupportedActionError",
    "InvalidParameterError",
    "SecurityViolationError",
    "action_registry",
    "UIAutomator",
    "AutomatorResult",
    "ui_automator",
    "StepExecutor",
    "StepExecutionResult",
    "step_executor"
]
