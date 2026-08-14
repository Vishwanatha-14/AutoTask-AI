import unittest
import asyncio
import os
import json
from pathlib import Path
from agent.memory.database import init_db, get_connection
from agent.memory.workflow_memory import WorkflowMemory
from agent.memory.models import Workflow, WorkflowStep
from agent.safety.guardrails import ExecutionGuardrails
from agent.executor.ui_driver import UIDriver
from agent.executor.verifier import StepVerifier
from agent.executor.runner import WorkflowRunner
from agent.observer.input_listener import RawUIEvent, InputListener
from agent.observer.observer_manager import SIMULATED_SCENARIOS
from agent.semantic.event_normalizer import EventNormalizer

class TestCorrectionPass(unittest.TestCase):

    def setUp(self):
        init_db()

    def test_01_vite_config_gemini_key_security(self):
        vite_config_path = Path("vite.config.ts")
        self.assertTrue(vite_config_path.exists())
        content = vite_config_path.read_text()
        self.assertNotIn("'process.env.GEMINI_API_KEY':", content)

    def test_02_websocket_endpoint_match(self):
        agent_api_path = Path("src/services/agentApi.ts")
        self.assertTrue(agent_api_path.exists())
        content = agent_api_path.read_text()
        self.assertIn("/ws/agent", content)
        self.assertNotIn("const wsUrl = `${protocol}//${window.location.host}/ws`;", content)

    def test_03_approval_bypass_prevention(self):
        s = WorkflowStep(
            id="s_unapproved",
            workflow_id="w_unapproved",
            step_order=1,
            action_name="click",
            target_element="Submit",
            parameters={},
            timeout_sec=10
        )
        w = Workflow(
            id="w_unapproved",
            name="Unapproved Workflow",
            intent="Testing approval gate",
            frequency=5,
            success_rate=1.0,
            confidence_score=0.99,
            risk_level="low",
            approval_status="pending",
            steps=[s]
        )
        WorkflowMemory.save_workflow(w)
        
        # Test guardrail check
        allowed, msg = ExecutionGuardrails.validate_workflow_execution(w, user_override=False)
        self.assertFalse(allowed)
        self.assertIn("explicit user approval", msg)

        # Test workflow runner execution failure
        res = asyncio.run(WorkflowRunner.run_workflow("w_unapproved", risk_approved=False))
        self.assertEqual(res.status, "failed")

    def test_04_autonomous_execution_gated(self):
        s = WorkflowStep(
            id="s_auto",
            workflow_id="w_high_conf",
            step_order=1,
            action_name="type",
            target_element="InputCell",
            parameters={},
            timeout_sec=10
        )
        w = Workflow(
            id="w_high_conf",
            name="High Confidence Low Risk Unapproved",
            intent="Testing auto-execution prevention",
            frequency=10,
            success_rate=1.0,
            confidence_score=1.0,
            risk_level="low",
            approval_status="pending",
            steps=[s]
        )
        allowed, msg = ExecutionGuardrails.validate_workflow_execution(w, user_override=False)
        self.assertFalse(allowed)
        self.assertIn("High confidence alone does not authorize execution", msg)

    def test_05_simulated_execution_status(self):
        res = UIDriver.execute_action("click", "ButtonX", {})
        self.assertEqual(res.get("status"), "simulated")
        self.assertTrue(res.get("simulated"))

    def test_06_simulated_verification_not_false_success(self):
        simulated_res = {"status": "simulated", "simulated": True, "detail": "Simulated click"}
        passed, msg = StepVerifier.verify_step("Button clicked", "ui_state", simulated_res)
        self.assertFalse(passed)
        self.assertIn("Simulated verification", msg)

    def test_07_observer_simulated_events(self):
        scenario = SIMULATED_SCENARIOS[0]
        event = scenario[0]
        self.assertTrue(getattr(event, "is_simulated", False))
        
        sem = EventNormalizer.normalize(event, {"element_name": "Test"})
        self.assertTrue(sem.context.get("is_simulated"))

    def test_08_input_listener_simulation_doc(self):
        doc = InputListener.__doc__
        self.assertIn("simulation/test", doc)

    def test_09_db_integrity(self):
        conn = get_connection()
        cursor = conn.cursor()
        cursor.execute("PRAGMA integrity_check;")
        res = cursor.fetchone()[0]
        conn.close()
        self.assertEqual(res, "ok")

if __name__ == '__main__':
    unittest.main()
