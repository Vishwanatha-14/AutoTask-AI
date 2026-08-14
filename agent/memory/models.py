from datetime import datetime
from typing import Optional, List, Dict, Any, Literal
from pydantic import BaseModel, Field
from agent.observer.input_listener import RawUIEvent

# Event Schemas
class TargetElement(BaseModel):
    type: Optional[str] = "element"
    name: Optional[str] = None
    automation_id: Optional[str] = None
    bounding_box: Optional[List[int]] = None

class SemanticEvent(BaseModel):
    event_id: str
    timestamp: str = Field(default_factory=lambda: datetime.utcnow().isoformat())
    application: str
    window_title: Optional[str] = None
    event_type: str = "UI_INTERACTION"
    action: str  # CLICK, INPUT, OPEN, SAVE, COPY, PASTE, etc.
    target: Optional[TargetElement] = None
    context: Dict[str, Any] = Field(default_factory=dict)
    sensitivity: str = "normal"

# Workflow Step Schema
class WorkflowStep(BaseModel):
    id: Optional[str] = None
    workflow_id: Optional[str] = None
    step_order: int
    action_name: str
    target_element: Optional[str] = None
    parameters: Dict[str, Any] = Field(default_factory=dict)
    expected_result: Optional[str] = None
    verification_type: Optional[str] = "ui_state"
    timeout_sec: int = 10

# Workflow Schema
class Workflow(BaseModel):
    id: str
    name: str
    intent: str
    frequency: int = 1
    success_rate: float = 1.0
    confidence_score: float = 0.0
    risk_level: Literal["low", "medium", "high"] = "low"
    approval_status: Literal["pending", "approved", "rejected", "ignored"] = "pending"
    trigger_type: Optional[str] = "context"
    trigger_config: Dict[str, Any] = Field(default_factory=dict)
    steps: List[WorkflowStep] = Field(default_factory=list)
    created_at: str = Field(default_factory=lambda: datetime.utcnow().isoformat())
    updated_at: str = Field(default_factory=lambda: datetime.utcnow().isoformat())

# Workflow Execution Log Schema
class ExecutionResult(BaseModel):
    id: str
    execution_id: str
    step_id: str
    status: Literal["success", "failed", "retried", "skipped", "simulated"]
    error_message: Optional[str] = None
    verification_passed: bool = True
    screenshot_path: Optional[str] = None
    timestamp: str = Field(default_factory=lambda: datetime.utcnow().isoformat())

class WorkflowExecution(BaseModel):
    id: str
    workflow_id: str
    status: Literal["running", "completed", "failed", "cancelled"]
    started_at: str = Field(default_factory=lambda: datetime.utcnow().isoformat())
    completed_at: Optional[str] = None
    trigger_reason: Optional[str] = None
    risk_approved_by_user: bool = False
    results: List[ExecutionResult] = Field(default_factory=list)

# System Status Schema
class AgentStatus(BaseModel):
    state: Literal["idle", "observing", "executing", "paused", "error"]
    emergency_stop: bool
    pause_learning: bool
    active_workflow_id: Optional[str] = None
    events_captured_count: int
    detected_workflows_count: int
    approved_workflows_count: int
