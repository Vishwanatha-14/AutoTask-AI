"""
Reasoning and Synthesis Logic for Workflow Intent, Generalization, and Risk Assessment
"""
import re
import json
import logging
from typing import List, Dict, Any, Tuple, Optional
from agent.ai.schemas import (
    PlannerCandidateInput,
    WorkflowVariable,
    PlannedStep,
    ReasoningSummary,
)
from agent.pattern.sequence_miner import RawSequencePattern
from agent.pattern.frequency_analyzer import FrequencyAnalyzer

logger = logging.getLogger("agent.ai.reasoning")

SYSTEM_PLANNER_PROMPT = """You are AutoTask AI Reasoning Engine, an expert desktop workflow planner.
Your responsibility is to analyze observed human desktop interaction traces and synthesize a structured, robust, generalized automation plan.

GUIDELINES:
1. INTENT UNDERSTANDING: Distinguish literal keystrokes/clicks from the underlying human goal. (e.g., clicking cells and typing 'Approved' is 'Invoice Approval Workflow').
2. WORKFLOW GENERALIZATION: Identify dynamic values that vary across repetitions (e.g. invoice IDs, dates, recipient emails, dollar amounts) and replace hardcoded values with templated placeholders like '{{invoice_id}}' or '{{amount}}'. Do not generalize constant UI labels (like 'Save' or 'Submit').
3. ACTION VOCABULARY: Use standardized action verbs: 'open_application', 'click_element', 'type_text', 'save_file', 'copy_data', 'paste_data', 'select_option', 'interact_element', 'wait_condition'.
4. RISK ASSESSMENT: Recommend risk level ('low', 'medium', 'high'). Financial operations, file deletions, or mass external communication should be classified as 'high' or 'medium'.
5. SAFETY: You are a PLANNER only. Actions are descriptive plans.

You MUST respond strictly with a valid JSON object adhering to this schema:
{
  "name": "Concise workflow title (3-6 words)",
  "intent": "Clear explanation of user intent (1-2 sentences)",
  "description": "Detailed summary of what this workflow accomplishes",
  "trigger_type": "context",
  "trigger_config": {
    "primary_app": "e.g. EXCEL.EXE",
    "condition": "e.g. When Invoice_Batch window is active"
  },
  "variables": [
    {
      "name": "variable_name",
      "type": "string|number|date|filepath|email|custom",
      "description": "Explanation of variable",
      "example_value": "e.g. INV-1001",
      "default_value": null,
      "is_dynamic": true
    }
  ],
  "steps": [
    {
      "step_order": 1,
      "action_name": "open_application|click_element|type_text|save_file|...",
      "target_element": "Clear UI component description",
      "parameters": {"key": "value or {{variable_name}}"},
      "expected_result": "Expected UI verification state",
      "verification_type": "ui_state|window_title|file_exists|none",
      "timeout_sec": 10
    }
  ],
  "confidence_score": 0.95,
  "risk_level": "low|medium|high",
  "requires_approval": true,
  "reasoning_summary": {
    "inferred_intent": "Summary of user objective",
    "evidence_used": ["Evidence point 1", "Evidence point 2"],
    "detected_variables": ["variable_name_1"],
    "generalization_rationale": "Why these variables were templated",
    "risk_justification": "Why this risk level was recommended",
    "confidence_factors": ["High repetition frequency", "Clean deterministic event chain"]
  }
}
"""


class VariableExtractor:
    """Extracts dynamic variables and generalizes workflow steps."""

    # Regex patterns for common entity types
    PATTERNS = {
        "invoice_id": re.compile(r"^(INV[-_]?\d+|#?\d{4,8})$", re.IGNORECASE),
        "email": re.compile(r"^[\w\.-]+@[\w\.-]+\.\w+$"),
        "date": re.compile(r"^\d{4}[-/]\d{1,2}[-/]\d{1,2}$|^\d{1,2}[-/]\d{1,2}[-/]\d{4}$"),
        "currency_amount": re.compile(r"^\$?\d+(?:,\d{3})*(?:\.\d{2})?$"),
        "filepath": re.compile(r"^(?:[a-zA-Z]:\\|/|~|\.\.?/|[\w-]+\.(?:xlsx|pdf|docx|csv|txt|json))$", re.IGNORECASE),
    }

    @classmethod
    def identify_variables(
        cls,
        events: List[Dict[str, Any]],
        observed_instances: Optional[List[List[Dict[str, Any]]]] = None
    ) -> List[WorkflowVariable]:
        """Identifies dynamic parameters from observed events or across multiple run instances."""
        variables: Dict[str, WorkflowVariable] = {}

        # 1. Instance-based differential extraction (if multiple runs provided)
        if observed_instances and len(observed_instances) >= 2:
            base_run = observed_instances[0]
            for run in observed_instances[1:]:
                if len(run) == len(base_run):
                    for idx, (step_a, step_b) in enumerate(zip(base_run, run)):
                        val_a = cls._extract_value(step_a)
                        val_b = cls._extract_value(step_b)
                        if val_a and val_b and val_a != val_b:
                            var_name = cls._suggest_variable_name(step_a, val_a, idx)
                            var_type = cls._infer_type(val_a)
                            variables[var_name] = WorkflowVariable(
                                name=var_name,
                                type=var_type,
                                description=f"Dynamic value observed in step {idx + 1} ({step_a.get('element_name') or 'input'})",
                                example_value=str(val_a),
                                default_value=str(val_a),
                                is_dynamic=True
                            )

        # 2. Heuristic extraction from single event stream values
        for idx, event in enumerate(events):
            val = cls._extract_value(event)
            if val and isinstance(val, str) and len(val.strip()) > 0:
                val_str = val.strip()
                inferred_type = cls._infer_type(val_str)
                if inferred_type != "string" or cls._looks_like_identifier(val_str):
                    var_name = cls._suggest_variable_name(event, val_str, idx)
                    if var_name not in variables:
                        variables[var_name] = WorkflowVariable(
                            name=var_name,
                            type=inferred_type,
                            description=f"Input value for '{event.get('element_name') or 'field'}'",
                            example_value=val_str,
                            default_value=val_str,
                            is_dynamic=True
                        )

        return list(variables.values())

    @classmethod
    def apply_generalization(
        cls,
        step: Dict[str, Any],
        variables: List[WorkflowVariable]
    ) -> Dict[str, Any]:
        """Replaces concrete literal values with templated placeholders {{variable_name}} in step parameters."""
        params = dict(step.get("parameters", {}))
        for var in variables:
            if var.example_value:
                for k, v in list(params.items()):
                    if isinstance(v, str) and var.example_value in v:
                        params[k] = v.replace(var.example_value, f"{{{{{var.name}}}}}")
        return params

    @classmethod
    def _extract_value(cls, event: Dict[str, Any]) -> Optional[str]:
        if event.get("value"):
            return str(event["value"])
        ctx = event.get("context") or event.get("context_json") or {}
        if isinstance(ctx, str):
            try:
                ctx = json.loads(ctx)
            except Exception:
                ctx = {}
        if ctx.get("entered_value"):
            return str(ctx["entered_value"])
        if ctx.get("value"):
            return str(ctx["value"])
        return None

    @classmethod
    def _infer_type(cls, val: str) -> str:
        for var_type, pattern in cls.PATTERNS.items():
            if pattern.match(val):
                if var_type == "currency_amount":
                    return "number"
                elif var_type == "invoice_id":
                    return "string"
                return var_type
        if val.isdigit():
            return "number"
        return "string"

    @classmethod
    def _looks_like_identifier(cls, val: str) -> bool:
        return bool(re.search(r"\d", val) and len(val) >= 3 and not val.lower().startswith("http"))

    @classmethod
    def _suggest_variable_name(cls, event: Dict[str, Any], val: str, idx: int) -> str:
        elem = event.get("element_name") or event.get("target") or ""
        elem_clean = re.sub(r"[^\w\s]", "", elem).strip().lower().replace(" ", "_")
        if elem_clean and len(elem_clean) <= 24:
            return f"{elem_clean}_val"
        
        inferred = cls._infer_type(val)
        if inferred == "email":
            return f"recipient_email_{idx + 1}"
        elif inferred == "filepath":
            return f"file_path_{idx + 1}"
        elif inferred == "number":
            return f"numeric_input_{idx + 1}"
        elif "inv" in val.lower():
            return f"invoice_id_{idx + 1}"
        return f"input_variable_{idx + 1}"


class IntentReasoner:
    """Derives high-level user goals and constructs reasoning prompts."""

    @staticmethod
    def build_candidate_input(
        pattern: RawSequencePattern,
        observed_instances: Optional[List[List[Dict[str, Any]]]] = None,
        user_preferences: Optional[Dict[str, Any]] = None
    ) -> PlannerCandidateInput:
        """Converts raw mined patterns into a sanitized, controlled planner candidate input."""
        apps = list(dict.fromkeys(e.get("application", "Desktop App") for e in pattern.events))
        confidence = FrequencyAnalyzer.calculate_confidence(pattern.count, len(pattern.events))

        sanitized_events = []
        for e in pattern.events:
            sanitized_events.append({
                "application": e.get("application"),
                "window_title": e.get("window_title"),
                "action_type": e.get("action_type"),
                "element_name": e.get("element_name"),
                "element_type": e.get("element_type"),
                "value": VariableExtractor._extract_value(e),
                "context": e.get("context_json") or e.get("context")
            })

        return PlannerCandidateInput(
            candidate_id=f"candidate_{abs(hash(pattern.sequence_key)) % 1000000}",
            events=sanitized_events,
            frequency=pattern.count,
            statistical_confidence=confidence,
            applications=apps,
            observed_instances=observed_instances or [],
            user_preferences=user_preferences or {}
        )

    @staticmethod
    def construct_user_prompt(candidate: PlannerCandidateInput) -> str:
        """Builds concise, token-efficient user prompt containing the observed candidate package."""
        events_summary = []
        for idx, e in enumerate(candidate.events):
            step_summary = {
                "step": idx + 1,
                "app": e.get("application"),
                "window": e.get("window_title"),
                "action": e.get("action_type"),
                "target": e.get("element_name"),
            }
            if e.get("value"):
                step_summary["value"] = e["value"]
            events_summary.append(step_summary)

        input_payload = {
            "candidate_id": candidate.candidate_id,
            "repetition_frequency": candidate.frequency,
            "statistical_confidence": candidate.statistical_confidence,
            "involved_applications": candidate.applications,
            "interaction_trace": events_summary,
        }

        if candidate.observed_instances:
            input_payload["observed_runs_count"] = len(candidate.observed_instances)

        return f"""Analyze the following observed interaction sequence and synthesize a structured automation plan:

```json
{json.dumps(input_payload, indent=2)}
```

Generate the complete JSON workflow plan according to the system instructions.
"""

    @staticmethod
    def evaluate_risk(steps: List[PlannedStep], apps: List[str]) -> Tuple[str, str]:
        """Evaluates risk level and provides clear justification."""
        high_risk_actions = {"delete", "remove", "drop", "terminate", "format", "transfer", "pay", "checkout"}
        medium_risk_actions = {"save_file", "overwrite", "submit", "send_email", "upload", "export"}

        for s in steps:
            action = s.action_name.lower()
            target = (s.target_element or "").lower()
            params_str = str(s.parameters).lower()

            if any(h in action or h in target for h in high_risk_actions):
                return "high", f"Step '{s.action_name}' on '{s.target_element}' involves destructive or financial operations."
            if any(m in action or m in target for m in medium_risk_actions):
                return "medium", f"Step '{s.action_name}' modifies external state or submits data."

        for app in apps:
            app_lower = app.lower()
            if any(term in app_lower for term in ["cmd.exe", "powershell", "bash", "terminal", "regedit"]):
                return "high", f"Involves system execution environment ({app})."

        return "low", "Routine desktop navigation and UI data entry."
