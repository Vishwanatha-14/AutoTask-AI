import os
import json
import logging
import uuid
from typing import List, Dict, Any, Optional
from agent.memory.models import Workflow, WorkflowStep
from agent.pattern.sequence_miner import RawSequencePattern
from agent.pattern.frequency_analyzer import FrequencyAnalyzer
from agent.llm.prompt_templates import WORKFLOW_SYNTHESIS_SYSTEM_PROMPT, WORKFLOW_SYNTHESIS_USER_PROMPT

logger = logging.getLogger("agent.llm.workflow_generator")

class WorkflowGenerator:
    @staticmethod
    async def generate_workflow(pattern: RawSequencePattern) -> Workflow:
        """Synthesizes a structured Workflow model from a raw event sequence pattern using Gemini LLM or fallback heuristic."""
        wf_id = f"wf_{uuid.uuid4().hex[:8]}"
        confidence = FrequencyAnalyzer.calculate_confidence(pattern.count, len(pattern.events))
        risk_level = FrequencyAnalyzer.evaluate_risk(pattern.events)

        # Attempt Gemini Generation if GEMINI_API_KEY is available
        api_key = os.getenv("GEMINI_API_KEY")
        if api_key:
            try:
                from google import genai
                client = genai.Client(
                    api_key=api_key,
                    http_options={"headers": {"User-Agent": "aistudio-build"}}
                )
                
                events_summary = [
                    {
                        "app": e.get("application"),
                        "window": e.get("window_title"),
                        "action": e.get("action_type"),
                        "target": e.get("element_name"),
                        "context": e.get("context_json") or e.get("context")
                    } for e in pattern.events
                ]

                prompt = WORKFLOW_SYNTHESIS_USER_PROMPT.format(events_json=json.dumps(events_summary, indent=2))
                response = client.models.generate_content(
                    model="gemini-3.6-flash",
                    contents=prompt,
                    config={
                        "system_instruction": WORKFLOW_SYNTHESIS_SYSTEM_PROMPT,
                        "response_mime_type": "application/json"
                    }
                )

                if response.text:
                    parsed = json.loads(response.text.strip())
                    steps = []
                    for idx, s in enumerate(parsed.get("steps", [])):
                        steps.append(WorkflowStep(
                            id=f"step_{uuid.uuid4().hex[:8]}",
                            workflow_id=wf_id,
                            step_order=idx + 1,
                            action_name=s.get("action_name", "interact_element"),
                            target_element=s.get("target_element", "UI Element"),
                            parameters=s.get("parameters", {}),
                            expected_result=s.get("expected_result", "Element updated"),
                            verification_type=s.get("verification_type", "ui_state"),
                            timeout_sec=s.get("timeout_sec", 10)
                        ))

                    return Workflow(
                        id=wf_id,
                        name=parsed.get("name", "Automated Task Sequence"),
                        intent=parsed.get("intent", "Automate repeating desktop user action chain"),
                        frequency=pattern.count,
                        success_rate=1.0,
                        confidence_score=confidence,
                        risk_level=risk_level,
                        approval_status="pending",
                        trigger_type=parsed.get("trigger_type", "context"),
                        trigger_config=parsed.get("trigger_config", {}),
                        steps=steps
                    )
            except Exception as e:
                logger.warning("Gemini LLM workflow generation failed or unavailable: %s. Using local synthesis heuristic.", e)

        # Fallback Local Rule-Based Heuristic
        return WorkflowGenerator._fallback_heuristic(wf_id, pattern, confidence, risk_level)

    @staticmethod
    def _fallback_heuristic(wf_id: str, pattern: RawSequencePattern, confidence: float, risk_level: str) -> Workflow:
        """Heuristic generator when offline or no API key present."""
        apps = list(set(e.get("application", "Desktop App") for e in pattern.events))
        primary_app = apps[0] if apps else "Desktop App"
        
        # Ingest document or window title if present
        first_doc = None
        for e in pattern.events:
            ctx = e.get("context_json") or e.get("context") or {}
            if isinstance(ctx, str):
                try:
                    ctx = json.loads(ctx)
                except Exception:
                    ctx = {}
            if ctx.get("active_document"):
                first_doc = ctx.get("active_document")
                break

        if first_doc:
            name = f"Process {first_doc}"
            intent = f"Automatically repeat multi-step action sequence for {first_doc} in {primary_app}."
        elif len(apps) > 1:
            name = f"Cross-App Workflow ({apps[0]} -> {apps[1]})"
            intent = f"Transfer data and execute actions across {', '.join(apps)}."
        else:
            name = f"{primary_app.split('.')[0].capitalize()} Automation Task"
            intent = f"Automate recurring interaction sequence in {primary_app}."

        steps = []
        for idx, e in enumerate(pattern.events):
            action = e.get("action_type", "UI_INTERACTION").lower()
            element = e.get("element_name") or "Control Element"
            
            steps.append(WorkflowStep(
                id=f"step_{uuid.uuid4().hex[:8]}",
                workflow_id=wf_id,
                step_order=idx + 1,
                action_name=action,
                target_element=element,
                parameters={"application": e.get("application"), "window_title": e.get("window_title")},
                expected_result=f"Verification successful for {element}",
                verification_type="ui_state",
                timeout_sec=10
            ))

        return Workflow(
            id=wf_id,
            name=name,
            intent=intent,
            frequency=pattern.count,
            success_rate=1.0,
            confidence_score=confidence,
            risk_level=risk_level,
            approval_status="pending",
            trigger_type="context",
            trigger_config={"primary_app": primary_app},
            steps=steps
        )
