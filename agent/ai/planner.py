"""
Gemini AI Planner & Structured Reasoning Engine
"""
import os
import json
import logging
import uuid
from typing import Optional, Dict, Any, List
from agent.ai.schemas import (
    PlannerCandidateInput,
    PlannedWorkflowOutput,
    PlannedStep,
    WorkflowVariable,
    ReasoningSummary,
)
from agent.ai.reasoning import (
    IntentReasoner,
    VariableExtractor,
    SYSTEM_PLANNER_PROMPT,
)
from agent.memory.models import Workflow, WorkflowStep
from agent.pattern.sequence_miner import RawSequencePattern

logger = logging.getLogger("agent.ai.planner")


class GeminiPlanner:
    """
    AI Planner responsible for intent reasoning, generalization, and structured workflow planning.
    
    CRITICAL ARCHITECTURAL BOUNDARY:
    - Gemini is a PLANNER ONLY.
    - It NEVER executes UI actions, shell commands, or arbitrary code.
    - All planned workflows default strictly to approval_status="pending".
    """

    def __init__(
        self,
        api_key: Optional[str] = None,
        model_name: str = "gemini-3.6-flash",
        client: Optional[Any] = None
    ):
        self.api_key = api_key or os.getenv("GEMINI_API_KEY")
        self.model_name = model_name
        self._client = client

    def _get_client(self) -> Any:
        if self._client is not None:
            return self._client
        if not self.api_key:
            return None
        try:
            from google import genai
            self._client = genai.Client(
                api_key=self.api_key,
                http_options={"headers": {"User-Agent": "aistudio-build"}}
            )
            return self._client
        except Exception as e:
            logger.warning("Failed to initialize Google GenAI client: %s", e)
            return None

    async def plan_workflow(self, candidate_input: PlannerCandidateInput) -> PlannedWorkflowOutput:
        """
        Synthesizes a validated, structured workflow plan from a candidate event trace.
        Attempts Gemini LLM generation, falling back safely to deterministic synthesis on failure.
        """
        client = self._get_client()

        if client:
            try:
                user_prompt = IntentReasoner.construct_user_prompt(candidate_input)
                response = client.models.generate_content(
                    model=self.model_name,
                    contents=user_prompt,
                    config={
                        "system_instruction": SYSTEM_PLANNER_PROMPT,
                        "response_mime_type": "application/json"
                    }
                )

                if response and response.text:
                    raw_text = response.text.strip()
                    return self.validate_and_parse_response(raw_text, candidate_input)
                else:
                    logger.warning("Gemini returned empty response for candidate %s", candidate_input.candidate_id)
            except Exception as e:
                logger.warning("Gemini planning failed for candidate %s: %s. Initiating safe fallback synthesis.", candidate_input.candidate_id, e)

        # Safe fallback generation when Gemini is unavailable or fails
        return self._generate_fallback_plan(candidate_input, reason="Gemini API offline or returned unparseable output")

    def validate_and_parse_response(
        self,
        response_text: str,
        candidate_input: Optional[PlannerCandidateInput] = None
    ) -> PlannedWorkflowOutput:
        """
        Validates raw JSON string output against Pydantic schema.
        Raises ValueError if invalid, or safely fixes recoverable schema nuances.
        """
        clean_text = response_text.strip()
        if clean_text.startswith("```json"):
            clean_text = clean_text[7:]
        if clean_text.startswith("```"):
            clean_text = clean_text[3:]
        if clean_text.endswith("```"):
            clean_text = clean_text[:-3]
        clean_text = clean_text.strip()

        parsed_json = json.loads(clean_text)

        # Enforce validation through Pydantic
        validated_plan = PlannedWorkflowOutput.model_validate(parsed_json)
        
        # Ensure reasoning summary has source tagged
        if validated_plan.reasoning_summary:
            validated_plan.reasoning_summary.source = "gemini"

        return validated_plan

    def _generate_fallback_plan(
        self,
        candidate_input: PlannerCandidateInput,
        reason: str
    ) -> PlannedWorkflowOutput:
        """
        Generates a transparent, rule-based fallback plan when LLM is unavailable.
        Explicitly marked with source='fallback'.
        """
        apps = candidate_input.applications or ["Desktop App"]
        primary_app = apps[0] if apps else "Desktop App"
        
        # Identify dynamic variables heuristically
        variables = VariableExtractor.identify_variables(
            candidate_input.events,
            candidate_input.observed_instances
        )

        steps: List[PlannedStep] = []
        for idx, e in enumerate(candidate_input.events):
            action_raw = str(e.get("action_type", "CLICK")).lower()
            element = e.get("element_name") or "UI Control"
            
            # Map to normalized action
            if "input" in action_raw or "type" in action_raw:
                action_name = "type_text"
            elif "save" in action_raw:
                action_name = "save_file"
            elif "open" in action_raw or "launch" in action_raw:
                action_name = "open_application"
            else:
                action_name = "click_element"

            params = {"application": e.get("application"), "window_title": e.get("window_title")}
            if e.get("value"):
                params["value"] = str(e["value"])

            # Apply variable templating
            generalized_params = VariableExtractor.apply_generalization({"parameters": params}, variables)

            steps.append(PlannedStep(
                step_order=idx + 1,
                action_name=action_name,
                target_element=element,
                parameters=generalized_params,
                expected_result=f"UI state updated for '{element}'",
                verification_type="ui_state",
                timeout_sec=10
            ))

        risk_level, risk_why = IntentReasoner.evaluate_risk(steps, apps)

        # Inferred intent
        app_names = ", ".join(apps)
        if len(apps) > 1:
            name = f"Cross-App Sync ({apps[0]} -> {apps[1]})"
            intent = f"Transfer and synchronize data across {app_names}."
        else:
            name = f"{primary_app.split('.')[0].capitalize()} Routine Automation"
            intent = f"Automate recurring interaction sequence in {primary_app}."

        return PlannedWorkflowOutput(
            name=name,
            intent=intent,
            description=f"Rule-based fallback plan for pattern {candidate_input.candidate_id}.",
            trigger_type="context",
            trigger_config={"primary_app": primary_app},
            variables=variables,
            steps=steps,
            confidence_score=candidate_input.statistical_confidence,
            risk_level=risk_level,
            requires_approval=True,
            reasoning_summary=ReasoningSummary(
                inferred_intent=intent,
                evidence_used=[f"Captured {len(candidate_input.events)} UI actions in {app_names}"],
                detected_variables=[v.name for v in variables],
                generalization_rationale="Identified repeating input parameters heuristically.",
                risk_justification=risk_why,
                confidence_factors=[f"Repetition frequency: {candidate_input.frequency}"],
                source="fallback"
            )
        )

    def to_workflow_model(
        self,
        plan: PlannedWorkflowOutput,
        workflow_id: Optional[str] = None,
        frequency: int = 1
    ) -> Workflow:
        """
        Maps a validated PlannedWorkflowOutput to the persistent Workflow entity.
        CRITICAL: Sets approval_status='pending' strictly.
        """
        wf_id = workflow_id or f"wf_{uuid.uuid4().hex[:8]}"
        
        workflow_steps = []
        for s in plan.steps:
            workflow_steps.append(WorkflowStep(
                id=f"step_{uuid.uuid4().hex[:8]}",
                workflow_id=wf_id,
                step_order=s.step_order,
                action_name=s.action_name,
                target_element=s.target_element,
                parameters=s.parameters,
                expected_result=s.expected_result,
                verification_type=s.verification_type,
                timeout_sec=s.timeout_sec
            ))

        trigger_cfg = dict(plan.trigger_config)
        if plan.variables:
            trigger_cfg["variables"] = [v.model_dump() for v in plan.variables]
        if plan.reasoning_summary:
            trigger_cfg["reasoning_summary"] = plan.reasoning_summary.model_dump()

        return Workflow(
            id=wf_id,
            name=plan.name,
            intent=plan.intent,
            frequency=frequency,
            success_rate=1.0,
            confidence_score=plan.confidence_score,
            risk_level=plan.risk_level,
            approval_status="pending",  # Strict security rule: Gemini output is always pending approval
            trigger_type=plan.trigger_type,
            trigger_config=trigger_cfg,
            steps=workflow_steps
        )

    async def plan_workflow_from_pattern(
        self,
        pattern: RawSequencePattern,
        observed_instances: Optional[List[List[Dict[str, Any]]]] = None
    ) -> Workflow:
        """Convenience method that converts a mined pattern to candidate input, plans it, and returns a Workflow."""
        candidate = IntentReasoner.build_candidate_input(pattern, observed_instances)
        plan = await self.plan_workflow(candidate)
        return self.to_workflow_model(plan, frequency=pattern.count)
