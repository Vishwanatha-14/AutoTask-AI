import unittest
import asyncio
import os
import json
from pathlib import Path
from agent.memory.database import init_db, get_connection
from agent.memory.workflow_memory import WorkflowMemory
from agent.memory.execution_memory import ExecutionMemory
from agent.memory.preference_memory import PreferenceMemory
from agent.memory.models import RawUIEvent as ModelRawUIEvent, SemanticEvent, Workflow, WorkflowStep, AgentStatus
from agent.observer.window_listener import WindowListener
from agent.observer.input_listener import RawUIEvent, InputListener
from agent.observer.privacy_filter import PrivacyFilter
from agent.observer.observer_manager import SIMULATED_SCENARIOS
from agent.semantic.event_pipeline import EventPipeline
from agent.semantic.event_normalizer import EventNormalizer
from agent.pattern.sequence_miner import SequenceMiner, RawSequencePattern
from agent.pattern.frequency_analyzer import FrequencyAnalyzer
from agent.pattern.mining_service import PatternMiningService
from agent.llm.workflow_generator import WorkflowGenerator
from agent.executor.runner import WorkflowRunner
from agent.executor.ui_driver import UIDriver
from agent.executor.verifier import StepVerifier
from agent.safety.guardrails import ExecutionGuardrails

class TestFullBackendSuite(unittest.TestCase):

    def setUp(self):
        init_db()

    # Original 10 Baseline Tests
    def test_01_pydantic_models(self):
        e = ModelRawUIEvent('CLICK', 'CLICK', 'chrome.exe', 'Title', 'Btn', 'button')
        self.assertEqual(e.event_type, 'CLICK')
        s = WorkflowStep(id='s1', workflow_id='w1', step_order=1, action_name='click', target_element='Btn', parameters={}, timeout_sec=10)
        w = Workflow(id='w1', name='WF 1', intent='Intent', frequency=1, success_rate=1.0, confidence_score=0.9, risk_level='low', approval_status='pending', trigger_type='context', trigger_config={}, steps=[s])
        self.assertEqual(w.id, 'w1')

    def test_02_sqlite_wal(self):
        conn = get_connection()
        cursor = conn.cursor()
        cursor.execute('PRAGMA journal_mode;')
        mode = cursor.fetchone()[0]
        conn.close()
        self.assertEqual(mode.lower(), 'wal')

    def test_03_raw_ui_event_import(self):
        from agent.memory.models import RawUIEvent
        e = RawUIEvent('KEYPRESS', 'TYPE', 'notepad.exe', 'Untitled')
        self.assertEqual(e.application, 'notepad.exe')

    def test_04_window_listener(self):
        title, app = WindowListener.get_active_window_info()
        self.assertIsNotNone(title)
        self.assertIsNotNone(app)
        wl = WindowListener()
        win = wl.get_active_window()
        self.assertEqual(win.window_title, title)

    def test_05_privacy_filter(self):
        self.assertTrue(PrivacyFilter.is_app_ignored('1Password.exe'))
        self.assertFalse(PrivacyFilter.is_app_ignored('excel.exe'))
        redacted = PrivacyFilter.redact_text('My pass is 1234-5678-9012-3456')
        self.assertIn('[REDACTED_CARD]', redacted)

    def test_06_event_pipeline(self):
        raw = RawUIEvent('CLICK', 'CLICK', 'chrome.exe', 'Invoice Form', 'Submit', 'button')
        evt = asyncio.run(EventPipeline.process_raw_event(raw))
        self.assertIsNotNone(evt)

    def test_07_sequence_miner(self):
        events = [
            {'application': 'excel.exe', 'window_title': 'Sheet1', 'action_type': 'CLICK', 'element_name': 'A1'},
            {'application': 'excel.exe', 'window_title': 'Sheet1', 'action_type': 'INPUT', 'element_name': 'A1', 'value': '100'},
            {'application': 'excel.exe', 'window_title': 'Sheet1', 'action_type': 'CLICK', 'element_name': 'Save'}
        ] * 3
        patterns = SequenceMiner.mine_patterns(events, min_support=2, min_length=2, max_length=5)
        self.assertGreaterEqual(len(patterns), 1)

    def test_08_workflow_generator(self):
        pattern = RawSequencePattern(
            sequence_key=('excel.exe', 'CLICK', 'Cell B2'),
            events=[
                {'application': 'EXCEL.EXE', 'window_title': 'Invoices', 'action_type': 'CLICK', 'element_name': 'Cell B2'},
                {'application': 'EXCEL.EXE', 'window_title': 'Invoices', 'action_type': 'INPUT', 'element_name': 'Cell B2', 'value': 'Approved'}
            ],
            count=3
        )
        wf = asyncio.run(WorkflowGenerator.generate_workflow(pattern))
        self.assertIsNotNone(wf)
        self.assertGreater(len(wf.steps), 0)

    def test_09_workflow_execution_approved(self):
        s = WorkflowStep(id='s_exec_1', workflow_id='w_exec_1', step_order=1, action_name='click', target_element='Btn', parameters={}, timeout_sec=10)
        w = Workflow(id='w_exec_1', name='Exec Test', intent='Intent', frequency=1, success_rate=1.0, confidence_score=0.9, risk_level='low', approval_status='approved', trigger_type='context', trigger_config={}, steps=[s])
        WorkflowMemory.save_workflow(w)
        res = asyncio.run(WorkflowRunner.run_workflow('w_exec_1', risk_approved=False, simulation_mode=True))
        self.assertEqual(res.status, 'completed')

    def test_10_gemini_import_check(self):
        from google import genai
        self.assertIsNotNone(genai)

    # Correction Pass Specific Regression Tests
    def test_11_vite_config_gemini_key_security(self):
        vite_config_path = Path("vite.config.ts")
        self.assertTrue(vite_config_path.exists())
        content = vite_config_path.read_text()
        self.assertNotIn("'process.env.GEMINI_API_KEY':", content)

    def test_12_websocket_endpoint_match(self):
        agent_api_path = Path("src/services/agentApi.ts")
        self.assertTrue(agent_api_path.exists())
        content = agent_api_path.read_text()
        self.assertIn("/ws/agent", content)
        self.assertNotIn("const wsUrl = `${protocol}//${window.location.host}/ws`;", content)

    def test_13_approval_bypass_prevention(self):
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
        
        allowed, msg = ExecutionGuardrails.validate_workflow_execution(w, user_override=False)
        self.assertFalse(allowed)
        self.assertIn("explicit user approval", msg)

        res = asyncio.run(WorkflowRunner.run_workflow("w_unapproved", risk_approved=False))
        self.assertEqual(res.status, "failed")

    def test_14_autonomous_execution_gated(self):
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

    def test_15_simulated_execution_status(self):
        res = UIDriver.execute_action("click", "ButtonX", {})
        self.assertEqual(res.get("status"), "simulated")
        self.assertTrue(res.get("simulated"))

    def test_16_simulated_verification_not_false_success(self):
        simulated_res = {"status": "simulated", "simulated": True, "detail": "Simulated click"}
        passed, msg = StepVerifier.verify_step("Button clicked", "ui_state", simulated_res)
        self.assertFalse(passed)
        self.assertIn("Simulated verification", msg)

    def test_17_observer_simulated_events(self):
        scenario = SIMULATED_SCENARIOS[0]
        event = scenario[0]
        self.assertTrue(getattr(event, "is_simulated", False))
        
        sem = EventNormalizer.normalize(event, {"element_name": "Test"})
        self.assertTrue(sem.context.get("is_simulated"))

    def test_18_input_listener_simulation_doc(self):
        doc = InputListener.__doc__
        self.assertIn("simulation/test", doc)

    def test_19_db_integrity(self):
        conn = get_connection()
        cursor = conn.cursor()
        cursor.execute("PRAGMA integrity_check;")
        res = cursor.fetchone()[0]
        conn.close()
        self.assertEqual(res, "ok")

if __name__ == '__main__':
    unittest.main()
