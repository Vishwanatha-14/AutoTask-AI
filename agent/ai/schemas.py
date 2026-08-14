"""
Pydantic Schemas for AI Planner and Reasoning Engine
"""
from typing import Optional, List, Dict, Any, Literal
from pydantic import BaseModel, Field, field_validator, model_validator


# Allowed action verbs for planned steps
ALLOWED_ACTIONS = {
    "open_application",
    "launch_app",
    "close_application",
    "click_element",
    "click_button",
    "double_click",
    "right_click",
    "type_text",
    "input_text",
    "clear_text",
    "press_key",
    "hotkey",
    "save_file",
    "copy_data",
    "paste_data",
    "select_option",
    "select_menu",
    "interact_element",
    "wait_condition",
    "switch_window",
    "scroll",
}


class WorkflowVariable(BaseModel):
    """Represents an extracted dynamic parameter in a generalized workflow."""
    name: str = Field(..., description="Variable identifier, e.g. 'invoice_id', 'recipient_email'")
    type: Literal["string", "number", "date", "filepath", "email", "url", "custom"] = Field(
        default="string", description="Inferred data type"
    )
    description: Optional[str] = Field(default=None, description="Explanation of variable meaning")
    example_value: Optional[str] = Field(default=None, description="Sample concrete value observed")
    default_value: Optional[str] = Field(default=None, description="Default fallback value if any")
    is_dynamic: bool = Field(default=True, description="True if value varies across executions")

    @field_validator("name")
    @classmethod
    def validate_variable_name(cls, v: str) -> str:
        v_clean = v.strip().replace("{{", "").replace("}}", "").strip()
        if not v_clean:
            raise ValueError("Variable name cannot be empty")
        return v_clean


class PlannedStep(BaseModel):
    """Represents a planned action step in a structured workflow."""
    step_order: int = Field(..., ge=1, description="1-indexed execution order")
    action_name: str = Field(..., description="Standardized action verb")
    target_element: Optional[str] = Field(default=None, description="Target UI component, button, or window")
    parameters: Dict[str, Any] = Field(default_factory=dict, description="Action parameters and templates")
    expected_result: Optional[str] = Field(default=None, description="Expected UI state after action")
    verification_type: Literal["ui_state", "window_title", "file_exists", "none"] = Field(
        default="ui_state", description="Verification strategy"
    )
    timeout_sec: int = Field(default=10, ge=1, le=300, description="Step execution timeout in seconds")

    @field_validator("action_name")
    @classmethod
    def validate_action_name(cls, v: str) -> str:
        v_norm = v.strip().lower().replace(" ", "_")
        # Direct check or substring match in allowed set
        if v_norm not in ALLOWED_ACTIONS:
            # Check common prefixes or synonyms
            found = False
            for allowed in ALLOWED_ACTIONS:
                if v_norm == allowed or (v_norm.startswith(allowed.split("_")[0]) and len(v_norm) > 2):
                    v_norm = allowed
                    found = True
                    break
            if not found:
                # If it's a descriptive interaction, map to interact_element or raise
                if "click" in v_norm:
                    return "click_element"
                elif "type" in v_norm or "input" in v_norm:
                    return "type_text"
                elif "open" in v_norm or "launch" in v_norm:
                    return "open_application"
                elif "save" in v_norm:
                    return "save_file"
                else:
                    raise ValueError(f"Invalid action_name '{v}'. Allowed actions: {sorted(list(ALLOWED_ACTIONS))}")
        return v_norm


class ReasoningSummary(BaseModel):
    """Concise, transparent reasoning metadata stored for auditing and explanation."""
    inferred_intent: str = Field(..., description="High-level user goal explanation")
    evidence_used: List[str] = Field(default_factory=list, description="Key interaction patterns that justify the plan")
    detected_variables: List[str] = Field(default_factory=list, description="List of generalized variable names")
    generalization_rationale: Optional[str] = Field(default=None, description="Reasoning behind dynamic variables")
    risk_justification: Optional[str] = Field(default=None, description="Why this risk level was recommended")
    confidence_factors: List[str] = Field(default_factory=list, description="Factors influencing confidence score")
    source: Literal["gemini", "fallback"] = Field(default="gemini", description="Origin of the plan")


class PlannedWorkflowOutput(BaseModel):
    """Structured plan output produced by the reasoning engine, validated before acceptance."""
    name: str = Field(..., min_length=2, max_length=120, description="Concise workflow title")
    intent: str = Field(..., min_length=5, description="High-level user intent")
    description: Optional[str] = Field(default=None, description="Detailed explanation of workflow purpose")
    trigger_type: str = Field(default="context", description="Trigger mechanism (e.g., context, manual)")
    trigger_config: Dict[str, Any] = Field(default_factory=dict, description="Trigger parameters")
    variables: List[WorkflowVariable] = Field(default_factory=list, description="Extracted dynamic variables")
    steps: List[PlannedStep] = Field(..., min_length=1, description="Sequential action plan")
    confidence_score: float = Field(..., ge=0.0, le=1.0, description="Confidence score between 0.0 and 1.0")
    risk_level: Literal["low", "medium", "high"] = Field(default="low", description="Recommended risk classification")
    requires_approval: bool = Field(default=True, description="Always requires explicit user approval")
    reasoning_summary: Optional[ReasoningSummary] = Field(default=None, description="Audit reasoning metadata")

    @field_validator("confidence_score")
    @classmethod
    def validate_confidence(cls, v: float) -> float:
        if v < 0.0 or v > 1.0:
            raise ValueError(f"Confidence score {v} must be between 0.0 and 1.0")
        return round(float(v), 4)

    @field_validator("requires_approval")
    @classmethod
    def enforce_approval_required(cls, v: bool) -> bool:
        # Planner outputs must ALWAYS require user approval
        return True


class PlannerCandidateInput(BaseModel):
    """Controlled, sanitized input package supplied to the Gemini reasoning engine."""
    candidate_id: str = Field(..., description="Unique ID of pattern or candidate")
    events: List[Dict[str, Any]] = Field(..., min_length=1, description="Sanitized semantic interaction event trace")
    frequency: int = Field(default=1, ge=1, description="Observed repetition count")
    statistical_confidence: float = Field(default=0.5, ge=0.0, le=1.0, description="Mining frequency confidence")
    applications: List[str] = Field(default_factory=list, description="Applications involved")
    observed_instances: List[List[Dict[str, Any]]] = Field(
        default_factory=list, description="Multiple runs of the same pattern for variable generalization"
    )
    user_preferences: Dict[str, Any] = Field(default_factory=dict, description="Active user automation preferences")
