"""
Phase 5 Comprehensive Test Suite: Gemini AI Planner & Structured Reasoning
"""
import unittest
import asyncio
import json
from unittest.mock import MagicMock, AsyncMock, patch
from pathlib import Path

from agent.memory.database import init_db, get_connection
from agent.memory.workflow_memory import WorkflowMemory
from agent.memory.models import Workflow, WorkflowStep
from agent.pattern.sequence_miner import RawSequencePattern
from agent.ai.schemas import (
    PlannerCandidateInput,
    PlannedWorkflowOutput,
    PlannedStep,
    WorkflowVariable,
    ReasoningSummary,
    ALLOWED_ACTIONS
)
from agent.ai.reasoning import (
    IntentReasoner,
    VariableExtractor,
    SYSTEM_PLANNER_PROMPT
)
from agent.ai.planner import GeminiPlanner
from agent.llm.workflow_generator import WorkflowGenerator
from agent.safety.guardrails import ExecutionGuardrails
from agent.executor.ui_driver import UIDriver
from agent.executor.verifier import StepVerifier
from agent.executor.runner import WorkflowRunner
from agent.observer.input_listener import RawUIEvent, InputListener
from agent.observer.observer_manager import SIMULATED_SCENARIOS
from agent.semantic.event_normalizer import EventNormalizer


class TestPhase5AIPlanner(unittest.TestCase):

    def setUp(self):
        init_db()

    # 1. Gemini planner initialization
    def test_01_planner_initialization(self):
        planner = GeminiPlanner(api_key="test_key", model_name="gemini-3.6-flash")
        self.assertEqual(planner.api_key, "test_key")
        self.assertEqual(planner.model_name, "gemini-3.6-flash")

    # 2. Structured planner input
    def test_02_structured_planner_input_schema(self):
        events = [
            {"application": "EXCEL.EXE", "window_title": "Invoices", "action_type": "CLICK", "element_name": "Cell A1"},
            {"application": "EXCEL.EXE", "window_title": "Invoices", "action_type": "INPUT", "element_name": "Cell A1", "value": "INV-1001"}
        ]
        candidate = PlannerCandidateInput(
            candidate_id="cand_001",
            events=events,
            frequency=3,
            statistical_confidence=0.85,
            applications=["EXCEL.EXE"],
            observed_instances=[events, events]
        )
        self.assertEqual(candidate.candidate_id, "cand_001")
        self.assertEqual(len(candidate.events), 2)
        self.assertEqual(candidate.frequency, 3)
        self.assertEqual(candidate.statistical_confidence, 0.85)

    # 3. Valid structured Gemini output
    def test_03_valid_structured_gemini_output(self):
        valid_json = json.dumps({
            "name": "Invoice Entry Automation",
            "intent": "Automate entering invoice details and saving the sheet",
            "description": "Fills invoice number and stores record",
            "trigger_type": "context",
            "trigger_config": {"primary_app": "EXCEL.EXE"},
            "variables": [
                {
                    "name": "invoice_id",
                    "type": "string",
                    "description": "Unique identifier of invoice",
                    "example_value": "INV-1001",
                    "default_value": "INV-1001",
                    "is_dynamic": True
                }
            ],
            "steps": [
                {
                    "step_order": 1,
                    "action_name": "click_element",
                    "target_element": "Cell A1",
                    "parameters": {"cell": "A1"},
                    "expected_result": "Cell focused",
                    "verification_type": "ui_state",
                    "timeout_sec": 10
                },
                {
                    "step_order": 2,
                    "action_name": "type_text",
                    "target_element": "Cell A1",
                    "parameters": {"value": "{{invoice_id}}"},
                    "expected_result": "Value entered",
                    "verification_type": "ui_state",
                    "timeout_sec": 10
                }
            ],
            "confidence_score": 0.95,
            "risk_level": "low",
            "requires_approval": True,
            "reasoning_summary": {
                "inferred_intent": "Enter invoice data",
                "evidence_used": ["Repeating invoice cell inputs"],
                "detected_variables": ["invoice_id"],
                "generalization_rationale": "Invoice ID changes per repetition",
                "risk_justification": "Non-destructive office spreadsheet input",
                "confidence_factors": ["High repetition count"]
            }
        })
        planner = GeminiPlanner()
        parsed = planner.validate_and_parse_response(valid_json)
        self.assertEqual(parsed.name, "Invoice Entry Automation")
        self.assertEqual(len(parsed.steps), 2)
        self.assertEqual(len(parsed.variables), 1)
        self.assertEqual(parsed.variables[0].name, "invoice_id")
        self.assertTrue(parsed.requires_approval)

    # 4. Malformed JSON handling & rejection
    def test_04_malformed_json_rejection(self):
        planner = GeminiPlanner()
        with self.assertRaises(json.JSONDecodeError):
            planner.validate_and_parse_response("This is not JSON at all: { broken ...")

    # 5. Missing fields rejection
    def test_05_missing_fields_rejection(self):
        planner = GeminiPlanner()
        incomplete_json = json.dumps({
            "name": "Incomplete Workflow"
            # Missing steps, intent, confidence_score, etc.
        })
        with self.assertRaises(Exception):
            planner.validate_and_parse_response(incomplete_json)

    # 6. Invalid confidence rejection
    def test_06_invalid_confidence_rejection(self):
        planner = GeminiPlanner()
        invalid_conf_json = json.dumps({
            "name": "Invalid Conf Workflow",
            "intent": "Testing confidence bounds",
            "steps": [
                {"step_order": 1, "action_name": "click_element", "target_element": "Btn"}
            ],
            "confidence_score": 1.5,  # Out of [0, 1] range
            "risk_level": "low",
            "requires_approval": True
        })
        with self.assertRaises(Exception):
            planner.validate_and_parse_response(invalid_conf_json)

    # 7. Invalid risk level rejection
    def test_07_invalid_risk_level_rejection(self):
        planner = GeminiPlanner()
        invalid_risk_json = json.dumps({
            "name": "Invalid Risk Workflow",
            "intent": "Testing risk values",
            "steps": [
                {"step_order": 1, "action_name": "click_element", "target_element": "Btn"}
            ],
            "confidence_score": 0.9,
            "risk_level": "extreme_danger",  # Invalid literal
            "requires_approval": True
        })
        with self.assertRaises(Exception):
            planner.validate_and_parse_response(invalid_risk_json)

    # 8. Invalid action rejection
    def test_08_invalid_action_rejection(self):
        with self.assertRaises(ValueError):
            PlannedStep(
                step_order=1,
                action_name="unauthorized_arbitrary_shell_exec",
                target_element="Terminal"
            )

    # 9. Intent extraction
    def test_09_intent_extraction(self):
        candidate_events = [
            {"application": "OUTLOOK.EXE", "window_title": "Inbox", "action_type": "CLICK", "element_name": "Invoice Email"},
            {"application": "EXCEL.EXE", "window_title": "Invoices", "action_type": "INPUT", "element_name": "Cell A1", "value": "100"},
            {"application": "EXCEL.EXE", "window_title": "Invoices", "action_type": "CLICK", "element_name": "Save"}
        ]
        candidate = PlannerCandidateInput(
            candidate_id="cand_intent",
            events=candidate_events,
            frequency=4,
            statistical_confidence=0.9,
            applications=["OUTLOOK.EXE", "EXCEL.EXE"]
        )
        planner = GeminiPlanner()
        fallback_plan = planner._generate_fallback_plan(candidate, reason="test")
        self.assertIn("Cross-App", fallback_plan.name)
        self.assertIn("Transfer and synchronize data", fallback_plan.intent)

    # 10. Workflow generalization
    def test_10_workflow_generalization(self):
        run1 = [
            {"application": "EXCEL.EXE", "action_type": "INPUT", "element_name": "Cell B2", "value": "INV-1001"}
        ]
        run2 = [
            {"application": "EXCEL.EXE", "action_type": "INPUT", "element_name": "Cell B2", "value": "INV-1002"}
        ]
        variables = VariableExtractor.identify_variables(run1, observed_instances=[run1, run2])
        self.assertGreaterEqual(len(variables), 1)
        var = variables[0]
        
        # Test templating
        step = {"parameters": {"value": "INV-1001", "app": "EXCEL.EXE"}}
        generalized = VariableExtractor.apply_generalization(step, [var])
        self.assertIn(f"{{{{{var.name}}}}}", generalized["value"])

    # 11. Dynamic variable extraction
    def test_11_dynamic_variable_extraction(self):
        events = [
            {"element_name": "Email Field", "action_type": "INPUT", "value": "customer@example.com"},
            {"element_name": "Amount Field", "action_type": "INPUT", "value": "$450.00"},
            {"element_name": "Invoice Number", "action_type": "INPUT", "value": "INV-9823"}
        ]
        variables = VariableExtractor.identify_variables(events)
        var_names = [v.name for v in variables]
        self.assertGreaterEqual(len(variables), 2)
        types = {v.type for v in variables}
        self.assertTrue("email" in types or "number" in types or "string" in types)

    # 12. Context handling (app/window/parameters)
    def test_12_context_handling(self):
        pattern = RawSequencePattern(
            sequence_key=("chrome.exe", "CLICK", "Submit"),
            events=[
                {"application": "chrome.exe", "window_title": "Portal", "action_type": "CLICK", "element_name": "Submit", "context": {"tab": "Billing"}}
            ],
            count=5
        )
        candidate = IntentReasoner.build_candidate_input(pattern)
        self.assertEqual(candidate.applications, ["chrome.exe"])
        prompt = IntentReasoner.construct_user_prompt(candidate)
        self.assertIn("chrome.exe", prompt)
        self.assertIn("Submit", prompt)

    # 13. Gemini API failure handling
    def test_13_gemini_api_failure_fallback(self):
        mock_client = MagicMock()
        mock_client.models.generate_content.side_effect = Exception("API Quota Exceeded")
        planner = GeminiPlanner(client=mock_client)
        
        candidate = PlannerCandidateInput(
            candidate_id="cand_fail",
            events=[{"application": "EXCEL.EXE", "action_type": "CLICK", "element_name": "Save"}],
            frequency=2,
            statistical_confidence=0.7,
            applications=["EXCEL.EXE"]
        )
        res = asyncio.run(planner.plan_workflow(candidate))
        self.assertEqual(res.reasoning_summary.source, "fallback")
        self.assertIsNotNone(res.name)
        self.assertEqual(len(res.steps), 1)

    # 14. Gemini timeout handling
    def test_14_gemini_timeout_handling(self):
        mock_client = MagicMock()
        mock_client.models.generate_content.side_effect = TimeoutError("Deadline exceeded")
        planner = GeminiPlanner(client=mock_client)
        
        candidate = PlannerCandidateInput(
            candidate_id="cand_timeout",
            events=[{"application": "EXCEL.EXE", "action_type": "CLICK", "element_name": "Save"}],
            frequency=2,
            statistical_confidence=0.7,
            applications=["EXCEL.EXE"]
        )
        res = asyncio.run(planner.plan_workflow(candidate))
        self.assertEqual(res.reasoning_summary.source, "fallback")

    # 15. Empty response handling
    def test_15_empty_response_handling(self):
        mock_client = MagicMock()
        mock_resp = MagicMock()
        mock_resp.text = ""
        mock_client.models.generate_content.return_value = mock_resp
        planner = GeminiPlanner(client=mock_client)
        
        candidate = PlannerCandidateInput(
            candidate_id="cand_empty",
            events=[{"application": "EXCEL.EXE", "action_type": "CLICK", "element_name": "Save"}],
            frequency=2,
            statistical_confidence=0.7,
            applications=["EXCEL.EXE"]
        )
        res = asyncio.run(planner.plan_workflow(candidate))
        self.assertEqual(res.reasoning_summary.source, "fallback")

    # 16. Approval remains pending
    def test_16_approval_remains_pending(self):
        planner = GeminiPlanner(api_key=None)  # Test deterministic fallback path
        candidate = PlannerCandidateInput(
            candidate_id="cand_approval",
            events=[{"application": "EXCEL.EXE", "action_type": "CLICK", "element_name": "Save"}],
            frequency=2,
            statistical_confidence=0.99,
            applications=["EXCEL.EXE"]
        )
        plan = asyncio.run(planner.plan_workflow(candidate))
        wf = planner.to_workflow_model(plan)
        self.assertEqual(wf.approval_status, "pending")
        self.assertTrue(plan.requires_approval)

    # 17. Gemini cannot directly execute actions (Strict Safety Boundary)
    def test_17_gemini_cannot_directly_execute_actions(self):
        planner = GeminiPlanner()
        # Verify planner has no execution methods like click, type, execute, run_command
        self.assertFalse(hasattr(planner, "click"))
        self.assertFalse(hasattr(planner, "type"))
        self.assertFalse(hasattr(planner, "execute_action"))
        self.assertFalse(hasattr(planner, "run_command"))
        
        # Verify steps produced by planner are purely declarative models
        step = PlannedStep(step_order=1, action_name="click_element", target_element="Btn")
        self.assertIsInstance(step, PlannedStep)

    # 18. Existing Workflow compatibility
    def test_18_existing_workflow_compatibility(self):
        pattern = RawSequencePattern(
            sequence_key=("EXCEL.EXE", "CLICK", "Cell A1"),
            events=[
                {"application": "EXCEL.EXE", "window_title": "Invoices", "action_type": "CLICK", "element_name": "Cell A1"},
                {"application": "EXCEL.EXE", "window_title": "Invoices", "action_type": "INPUT", "element_name": "Cell A1", "value": "INV-1001"}
            ],
            count=3
        )
        with patch.object(GeminiPlanner, "_get_client", return_value=None):
            wf = asyncio.run(WorkflowGenerator.generate_workflow(pattern))
            self.assertIsInstance(wf, Workflow)
            self.assertEqual(wf.approval_status, "pending")
            self.assertEqual(len(wf.steps), 2)
            
            # Save to database and read back
            saved = WorkflowMemory.save_workflow(wf)
            retrieved = WorkflowMemory.get_workflow(wf.id)
            self.assertIsNotNone(retrieved)
            self.assertEqual(retrieved.name, wf.name)

    # 19. Existing WorkflowStep compatibility
    def test_19_existing_workflow_step_compatibility(self):
        step = WorkflowStep(
            id="s_test",
            workflow_id="wf_test",
            step_order=1,
            action_name="type_text",
            target_element="Search Box",
            parameters={"query": "{{search_term}}"},
            expected_result="Search results visible",
            verification_type="ui_state",
            timeout_sec=15
        )
        self.assertEqual(step.action_name, "type_text")
        self.assertEqual(step.timeout_sec, 15)

    # 20. Regression tests for all previous correction-pass tests
    def test_20_correction_pass_regressions(self):
        # 1. Vite config gemini key check
        vite_config_path = Path("vite.config.ts")
        self.assertTrue(vite_config_path.exists())
        self.assertNotIn("'process.env.GEMINI_API_KEY':", vite_config_path.read_text())

        # 2. WebSocket endpoint match
        agent_api_path = Path("src/services/agentApi.ts")
        self.assertTrue(agent_api_path.exists())
        self.assertIn("/ws/agent", agent_api_path.read_text())

        # 3. Approval bypass prevention
        s = WorkflowStep(id="s_reg", workflow_id="w_reg", step_order=1, action_name="click", target_element="Submit")
        w = Workflow(id="w_reg", name="Reg WF", intent="Intent", frequency=1, confidence_score=0.99, risk_level="low", approval_status="pending", steps=[s])
        allowed, msg = ExecutionGuardrails.validate_workflow_execution(w, user_override=False)
        self.assertFalse(allowed)

        # 4. Autonomous execution gated
        allowed_auto, _ = ExecutionGuardrails.validate_workflow_execution(w, user_override=False)
        self.assertFalse(allowed_auto)

        # 5. Simulated execution status
        res_driver = UIDriver.execute_action("click", "Btn", {})
        self.assertEqual(res_driver.get("status"), "simulated")

        # 6. Simulated verification not false success
        passed_v, msg_v = StepVerifier.verify_step("Btn clicked", "ui_state", res_driver)
        self.assertFalse(passed_v)

        # 7. Observer simulated events
        scenario = SIMULATED_SCENARIOS[0]
        self.assertTrue(getattr(scenario[0], "is_simulated", False))

        # 8. Input listener simulation doc
        self.assertIn("simulation/test", InputListener.__doc__)

        # 9. DB integrity
        conn = get_connection()
        cursor = conn.cursor()
        cursor.execute("PRAGMA integrity_check;")
        self.assertEqual(cursor.fetchone()[0], "ok")
        conn.close()


if __name__ == '__main__':
    unittest.main()
