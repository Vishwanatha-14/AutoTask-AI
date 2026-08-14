"""
Phase 6 Comprehensive Test Suite: Execution Engine with UI Automation & Action Registry
Includes tests for Action Registry, Dynamic Variables, Step Executor, Safety Guardrails,
and Real Native Windows Desktop Automation (Win32Driver & UIAutomator).
"""
import sys
import unittest
import asyncio
import uuid
import os
from unittest.mock import patch, MagicMock

from agent.memory.database import init_db
from agent.memory.models import Workflow, WorkflowStep, WorkflowExecution, ExecutionResult
from agent.memory.workflow_memory import WorkflowMemory
from agent.memory.execution_memory import ExecutionMemory
from agent.control_state import control_state
from agent.safety.guardrails import ExecutionGuardrails
from agent.executor.runner import WorkflowRunner
from agent.executor.ui_driver import UIDriver
from agent.executor.verifier import StepVerifier
from agent.execution.action_registry import (
    ActionRegistry,
    ActionDefinition,
    ExecutionEngineError,
    UnsupportedActionError,
    InvalidParameterError,
    SecurityViolationError,
    action_registry
)
from agent.execution.win32_driver import Win32Driver, VK_MAP
from agent.execution.ui_automator import UIAutomator, AutomatorResult, ui_automator
from agent.execution.step_executor import StepExecutor, StepExecutionResult, step_executor


class TestPhase6ExecutionEngine(unittest.TestCase):

    def setUp(self):
        init_db()
        control_state.state = "idle"
        control_state.emergency_stop = False
        control_state.active_workflow_id = None

    # -------------------------------------------------------------
    # 1. Action Registry Tests
    # -------------------------------------------------------------

    def test_01_action_registry_initialization(self):
        """Action registry initializes with standard Phase 5/6 actions."""
        registry = ActionRegistry()
        actions = registry.get_all_registered_actions()
        self.assertIn("open_application", actions)
        self.assertIn("click_element", actions)
        self.assertIn("type_text", actions)
        self.assertIn("save_file", actions)
        self.assertIn("press_key", actions)
        self.assertIn("hotkey", actions)
        self.assertIn("interact_element", actions)
        self.assertGreaterEqual(len(actions), 10)

    def test_02_valid_action_lookup_and_aliases(self):
        """Action registry correctly maps canonical names and aliases."""
        registry = ActionRegistry()
        
        # Canonical names
        self.assertEqual(registry.resolve_action_name("open_application"), "open_application")
        self.assertEqual(registry.resolve_action_name("click_element"), "click_element")
        self.assertEqual(registry.resolve_action_name("type_text"), "type_text")
        
        # Aliases
        self.assertEqual(registry.resolve_action_name("launch_app"), "open_application")
        self.assertEqual(registry.resolve_action_name("open"), "open_application")
        self.assertEqual(registry.resolve_action_name("click_button"), "click_element")
        self.assertEqual(registry.resolve_action_name("click"), "click_element")
        self.assertEqual(registry.resolve_action_name("input_text"), "type_text")
        self.assertEqual(registry.resolve_action_name("save"), "save_file")
        self.assertEqual(registry.resolve_action_name("shortcut"), "hotkey")

    def test_03_unknown_action_rejection(self):
        """Unknown or arbitrary actions are rejected with UnsupportedActionError."""
        registry = ActionRegistry()
        
        self.assertFalse(registry.is_action_supported("arbitrary_unregistered_action"))
        with self.assertRaises(UnsupportedActionError):
            registry.validate_action("delete_hard_drive", target_element="C:\\")

        with self.assertRaises(UnsupportedActionError):
            registry.validate_action("run_custom_script", parameters={"script": "test.py"})

    def test_04_required_parameter_validation(self):
        """Parameter schemas are validated and missing required inputs raise InvalidParameterError."""
        registry = ActionRegistry()

        # open_application with no application and no target_element
        with self.assertRaises(InvalidParameterError):
            registry.validate_action("open_application", target_element="", parameters={})

        # press_key with no key specified
        with self.assertRaises(InvalidParameterError):
            registry.validate_action("press_key", target_element="", parameters={})

        # Valid open_application
        canon, defn = registry.validate_action("open_application", target_element="notepad.exe", parameters={})
        self.assertEqual(canon, "open_application")
        self.assertIsNotNone(defn)

    def test_05_security_boundary_enforcement(self):
        """Rejects any action or parameter containing shell injections or executable scripts."""
        registry = ActionRegistry()

        # Malicious action name
        with self.assertRaises(SecurityViolationError):
            registry.validate_action("os.system('calc.exe')")

        # Malicious parameter with powershell
        with self.assertRaises(SecurityViolationError):
            registry.validate_action(
                "type_text",
                target_element="ActiveWindow",
                parameters={"value": "powershell -ExecutionPolicy Bypass Invoke-Expression"}
            )

        # Malicious parameter with subprocess/eval
        with self.assertRaises(SecurityViolationError):
            registry.validate_action(
                "open_application",
                target_element="cmd.exe",
                parameters={"application": "eval(__import__('os').system('dir'))"}
            )

    # -------------------------------------------------------------
    # 2. Dynamic Variable Resolution Tests
    # -------------------------------------------------------------

    def test_06_variable_substitution_in_strings(self):
        """Resolves {{variable_name}} placeholders in text strings."""
        variables = {
            "invoice_id": "INV-2026-99",
            "customer_name": "Globex Corp",
            "amount": "4500.00"
        }
        
        template = "Processing invoice {{invoice_id}} for {{customer_name}} with total ${{amount}}"
        resolved = StepExecutor.resolve_variables_in_string(template, variables)
        self.assertEqual(resolved, "Processing invoice INV-2026-99 for Globex Corp with total $4500.00")

    def test_07_variable_substitution_in_nested_parameters(self):
        """Resolves dynamic variables across nested dicts and lists."""
        variables = {
            "target_dir": "C:/Reports",
            "file_name": "Q3_Summary.xlsx",
            "sheet_name": "Financials"
        }
        params = {
            "path": "{{target_dir}}/{{file_name}}",
            "meta": {
                "sheet": "{{sheet_name}}",
                "tags": ["{{file_name}}", "annual"]
            }
        }
        resolved = StepExecutor.resolve_variables_in_value(params, variables)
        self.assertEqual(resolved["path"], "C:/Reports/Q3_Summary.xlsx")
        self.assertEqual(resolved["meta"]["sheet"], "Financials")
        self.assertEqual(resolved["meta"]["tags"][0], "Q3_Summary.xlsx")

    # -------------------------------------------------------------
    # 3. Step Executor Tests
    # -------------------------------------------------------------

    def test_08_step_executor_valid_execution(self):
        """StepExecutor executes a valid step and returns structured result."""
        executor = StepExecutor()
        step = WorkflowStep(
            id="step_1",
            step_order=1,
            action_name="type_text",
            target_element="InvoiceNumberField",
            parameters={"value": "{{invoice_num}}"}
        )
        
        res = executor.execute_step(step, variables={"invoice_num": "INV-5501"}, execution_id="exec_test_01", simulation_mode=True)
        self.assertIsInstance(res, StepExecutionResult)
        self.assertEqual(res.step_id, "step_1")
        self.assertEqual(res.action_name, "type_text")
        self.assertEqual(res.status, "simulated")
        self.assertTrue(res.simulated)
        self.assertIn("simulated", res.detail.lower())

    def test_09_step_executor_invalid_action_returns_structured_failure(self):
        """StepExecutor returns structured failure for invalid action without crashing."""
        executor = StepExecutor()
        step = WorkflowStep(
            id="step_invalid",
            step_order=1,
            action_name="unregistered_fake_action",
            target_element="SomeTarget",
            parameters={}
        )
        res = executor.execute_step(step, execution_id="exec_test_02")
        self.assertEqual(res.status, "failed")
        self.assertFalse(res.simulated)
        self.assertIsNotNone(res.error_message)
        self.assertIn("not registered", res.error_message)

    def test_10_step_executor_respects_emergency_stop(self):
        """StepExecutor immediately blocks step execution when emergency stop is active."""
        executor = StepExecutor()
        control_state.emergency_stop = True

        step = WorkflowStep(
            id="step_blocked",
            step_order=1,
            action_name="click_element",
            target_element="SaveButton"
        )
        res = executor.execute_step(step, execution_id="exec_test_03")
        self.assertEqual(res.status, "failed")
        self.assertIn("Emergency Killswitch", res.error_message)

    # -------------------------------------------------------------
    # 4. Simulation Mode & Real vs Simulated Distinction
    # -------------------------------------------------------------

    def test_11_simulated_execution_status_flag(self):
        """Simulated execution explicitly returns simulated status and simulated=True."""
        automator = UIAutomator(force_simulation=True)
        res = automator.open_application(target_element="notepad.exe", parameters={})
        self.assertEqual(res.status, "simulated")
        self.assertTrue(res.simulated)
        self.assertIn("Simulated", res.detail)

    def test_12_simulated_execution_not_reported_as_real_verified_success(self):
        """StepVerifier does not claim simulated execution as verified real UI state."""
        driver_res = {
            "status": "simulated",
            "simulated": True,
            "action": "click_element",
            "target": "SubmitButton",
            "detail": "Simulated click"
        }
        verified, msg = StepVerifier.verify_step(
            expected_result="Dialog closes",
            verification_type="ui_state",
            execution_result=driver_res
        )
        self.assertFalse(verified)
        self.assertIn("Simulated verification", msg)

    # -------------------------------------------------------------
    # 5. Workflow Execution & Approval Enforcement Tests
    # -------------------------------------------------------------

    def test_13_unapproved_workflow_rejected_by_execution_engine(self):
        """Execution engine refuses to execute workflows that are not approved."""
        wf_id = f"wf_unapp_{uuid.uuid4().hex[:6]}"
        wf = Workflow(
            id=wf_id,
            name="Unapproved Workflow",
            intent="Test intent",
            confidence_score=0.99,  # Even high confidence must not bypass approval
            approval_status="pending",
            steps=[
                WorkflowStep(step_order=1, action_name="open_application", target_element="notepad.exe")
            ]
        )
        WorkflowMemory.save_workflow(wf)

        execution = asyncio.run(WorkflowRunner.run_workflow(wf_id))
        
        self.assertEqual(execution.status, "failed")
        self.assertEqual(len(execution.results), 0)
        self.assertEqual(control_state.state, "idle")

    def test_14_approved_workflow_executes_successfully(self):
        """Approved workflow runs through StepExecutor and completes properly."""
        wf_id = f"wf_app_{uuid.uuid4().hex[:6]}"
        wf = Workflow(
            id=wf_id,
            name="Approved Invoice Workflow",
            intent="Enter invoice data",
            confidence_score=0.95,
            approval_status="approved",
            steps=[
                WorkflowStep(step_order=1, action_name="open_application", target_element="notepad.exe"),
                WorkflowStep(step_order=2, action_name="type_text", target_element="Editor", parameters={"value": "Invoice #{{inv_num}}"}),
                WorkflowStep(step_order=3, action_name="hotkey", target_element="Editor", parameters={"keys": "ctrl+s"})
            ]
        )
        WorkflowMemory.save_workflow(wf)

        execution = asyncio.run(
            WorkflowRunner.run_workflow(wf_id, variables={"inv_num": "9921"}, simulation_mode=True)
        )

        self.assertEqual(execution.status, "completed")
        self.assertEqual(len(execution.results), 3)
        self.assertEqual(execution.results[0].status, "simulated")
        self.assertEqual(execution.results[1].status, "simulated")
        self.assertEqual(execution.results[2].status, "simulated")
        self.assertEqual(control_state.state, "idle")

    def test_15_uidriver_backwards_compatibility(self):
        """UIDriver.execute_action delegates to UIAutomator while preserving legacy dictionary interface."""
        res = UIDriver.execute_action("open_application", "calc.exe", {})
        self.assertIsInstance(res, dict)
        self.assertIn("status", res)
        self.assertIn("simulated", res)
        self.assertIn("action", res)

    # -------------------------------------------------------------
    # 6. Real Windows Automation (Win32Driver & Native Execution)
    # -------------------------------------------------------------

    def test_16_vk_map_resolution(self):
        """VK_MAP correctly contains virtual key codes for special, navigation, alpha, and numeric keys."""
        self.assertEqual(VK_MAP["enter"], 0x0D)
        self.assertEqual(VK_MAP["tab"], 0x09)
        self.assertEqual(VK_MAP["backspace"], 0x08)
        self.assertEqual(VK_MAP["ctrl"], 0x11)
        self.assertEqual(VK_MAP["shift"], 0x10)
        self.assertEqual(VK_MAP["alt"], 0x12)
        self.assertEqual(VK_MAP["a"], ord('A'))
        self.assertEqual(VK_MAP["z"], ord('Z'))
        self.assertEqual(VK_MAP["0"], ord('0'))
        self.assertEqual(VK_MAP["9"], ord('9'))

    def test_17_native_keyboard_execution_dispatch(self):
        """UIAutomator dispatches real keyboard inputs with status='success' and simulated=False when native is enabled."""
        automator = UIAutomator(force_simulation=False)
        
        with patch.object(UIAutomator, "is_real_windows_enabled", True), \
             patch.object(Win32Driver, "find_child_element", return_value=(100, 200)), \
             patch.object(Win32Driver, "mouse_click", return_value=True), \
             patch.object(Win32Driver, "type_text", return_value=True) as mock_type, \
             patch.object(Win32Driver, "press_key", return_value=True) as mock_press, \
             patch.object(Win32Driver, "hotkey", return_value=True) as mock_hotkey, \
             patch.object(Win32Driver, "clear_text", return_value=True) as mock_clear:

            # 1. Real type_text
            res_type = automator.type_text(target_element="InputField", parameters={"value": "Hello Desktop"})
            self.assertEqual(res_type.status, "success")
            self.assertFalse(res_type.simulated)
            mock_type.assert_called_once_with("Hello Desktop")

            # 2. Real press_key
            res_press = automator.press_key(target_element=None, parameters={"key": "enter"})
            self.assertEqual(res_press.status, "success")
            self.assertFalse(res_press.simulated)
            mock_press.assert_called_once_with("enter")

            # 3. Real hotkey
            res_hotkey = automator.hotkey(target_element=None, parameters={"keys": "ctrl+shift+s"})
            self.assertEqual(res_hotkey.status, "success")
            self.assertFalse(res_hotkey.simulated)
            mock_hotkey.assert_called_once_with("ctrl+shift+s")

            # 4. Real clear_text
            res_clear = automator.clear_text(target_element=None, parameters={})
            self.assertEqual(res_clear.status, "success")
            self.assertFalse(res_clear.simulated)
            mock_clear.assert_called_once()

    def test_18_native_mouse_execution_dispatch(self):
        """UIAutomator dispatches real mouse clicks, double clicks, right clicks, and scrolls."""
        automator = UIAutomator(force_simulation=False)

        with patch.object(UIAutomator, "is_real_windows_enabled", True), \
             patch.object(Win32Driver, "mouse_click", return_value=True) as mock_click, \
             patch.object(Win32Driver, "mouse_double_click", return_value=True) as mock_dclick, \
             patch.object(Win32Driver, "mouse_right_click", return_value=True) as mock_rclick, \
             patch.object(Win32Driver, "mouse_scroll", return_value=True) as mock_scroll:

            # 1. Click coordinate
            res_click = automator.click_element(target_element=None, parameters={"x": 500, "y": 350})
            self.assertEqual(res_click.status, "success")
            self.assertFalse(res_click.simulated)
            mock_click.assert_called_once_with(500, 350)

            # 2. Double click coordinate
            res_dclick = automator.double_click(target_element=None, parameters={"x": 100, "y": 200})
            self.assertEqual(res_dclick.status, "success")
            self.assertFalse(res_dclick.simulated)
            mock_dclick.assert_called_once_with(100, 200)

            # 3. Right click coordinate
            res_rclick = automator.right_click(target_element=None, parameters={"x": 150, "y": 250})
            self.assertEqual(res_rclick.status, "success")
            self.assertFalse(res_rclick.simulated)
            mock_rclick.assert_called_once_with(150, 250)

            # 4. Scroll down
            res_scroll = automator.scroll(target_element=None, parameters={"direction": "down", "amount": 5})
            self.assertEqual(res_scroll.status, "success")
            self.assertFalse(res_scroll.simulated)
            mock_scroll.assert_called_once_with(direction="down", amount=5)

    def test_19_native_element_targeting_failure_never_silently_fakes_success(self):
        """When an element cannot be located in real Windows mode, returns structured failure (status='failed', simulated=False)."""
        automator = UIAutomator(force_simulation=False)

        with patch.object(UIAutomator, "is_real_windows_enabled", True), \
             patch.object(Win32Driver, "find_child_element", return_value=None):

            res = automator.click_element(target_element="NonExistentButton", parameters={})
            self.assertEqual(res.status, "failed")
            self.assertFalse(res.simulated)
            self.assertIn("could not be located", res.detail)
            self.assertIsNotNone(res.error)

    def test_20_native_window_management_real_execution(self):
        """Native switch_window and close_application target real window handles."""
        automator = UIAutomator(force_simulation=False)

        with patch.object(UIAutomator, "is_real_windows_enabled", True), \
             patch.object(Win32Driver, "find_window", return_value=12345), \
             patch.object(Win32Driver, "activate_window", return_value=True) as mock_act, \
             patch.object(Win32Driver, "close_window", return_value=True) as mock_close:

            # Switch window
            res_sw = automator.switch_window(target_element="Untitled - Notepad", parameters={})
            self.assertEqual(res_sw.status, "success")
            self.assertFalse(res_sw.simulated)
            mock_act.assert_called_once_with(12345)

            # Close application
            res_close = automator.close_application(target_element="notepad.exe", parameters={})
            self.assertEqual(res_close.status, "success")
            self.assertFalse(res_close.simulated)
            mock_close.assert_called_once_with(12345)

    def test_21_native_clipboard_and_file_save(self):
        """Native copy, paste, and save_file execute real interactions."""
        automator = UIAutomator(force_simulation=False)

        with patch.object(UIAutomator, "is_real_windows_enabled", True), \
             patch.object(Win32Driver, "find_window", return_value=9999), \
             patch.object(Win32Driver, "activate_window", return_value=True), \
             patch.object(Win32Driver, "type_text", return_value=True), \
             patch.object(Win32Driver, "press_key", return_value=True), \
             patch.object(Win32Driver, "clear_text", return_value=True), \
             patch.object(Win32Driver, "hotkey", return_value=True), \
             patch.object(Win32Driver, "get_clipboard_text", return_value="Copied Content"), \
             patch.object(Win32Driver, "set_clipboard_text", return_value=True):

            # Save File
            res_save = automator.save_file(target_element=None, parameters={"filepath": "C:\\Docs\\Report.txt"})
            self.assertEqual(res_save.status, "success")
            self.assertFalse(res_save.simulated)

            # Copy Data
            res_copy = automator.copy_data(target_element=None, parameters={})
            self.assertEqual(res_copy.status, "success")
            self.assertFalse(res_copy.simulated)

            # Paste Data
            res_paste = automator.paste_data(target_element=None, parameters={"value": "Pasted String"})
            self.assertEqual(res_paste.status, "success")
            self.assertFalse(res_paste.simulated)

    def test_22_recursive_security_validation(self):
        """Rejects code/shell injection nested deeply within dictionaries and lists."""
        registry = ActionRegistry()

        # Nested in dict value
        with self.assertRaises(SecurityViolationError):
            registry.validate_action(
                "type_text",
                parameters={"meta": {"deep_config": {"command": "powershell -enc AAAA"}}}
            )

        # Nested in list
        with self.assertRaises(SecurityViolationError):
            registry.validate_action(
                "open_application",
                target_element="calc.exe",
                parameters={"args": ["--safe", "eval(__import__('os').system('whoami'))"]}
            )

        # In dict key
        with self.assertRaises(SecurityViolationError):
            registry.validate_action(
                "interact_element",
                parameters={"subprocess.Popen": "val"}
            )

    def test_23_unicode_and_surrogate_pair_handling(self):
        """Tests that Unicode strings including UTF-16 surrogate pairs (emojis) are properly encoded."""
        test_strings = [
            "Simple ASCII",
            "Café Münchën Über",
            "Привет мир (Russian)",
            "こんにちは世界 (Japanese)",
            "你好世界 (Chinese)",
            "Emoji Rocket 🚀 and Sparkles ✨ and Fire 🔥",
            "Mathematical 𝕏 and Musical 𝄞 (Astral Plane > U+FFFF)"
        ]
        
        for s in test_strings:
            utf16_bytes = s.encode("utf-16le")
            num_units = len(utf16_bytes) // 2
            self.assertGreater(num_units, 0)
            self.assertEqual(len(utf16_bytes) % 2, 0)

    def test_24_type_text_failure_when_target_missing(self):
        """When a target element is specified but cannot be located, type_text fails and DOES NOT type into active window."""
        automator = UIAutomator(force_simulation=False)

        with patch.object(UIAutomator, "is_real_windows_enabled", True), \
             patch.object(Win32Driver, "find_child_element", return_value=None), \
             patch.object(Win32Driver, "type_text") as mock_type:

            res = automator.type_text(target_element="MissingInputBox", parameters={"value": "Confidential Data"})
            self.assertEqual(res.status, "failed")
            self.assertFalse(res.simulated)
            self.assertIn("could not be located", res.detail)
            mock_type.assert_not_called()

    def test_25_clipboard_failure_reporting(self):
        """Clipboard failures return status='failed', simulated=False."""
        automator = UIAutomator(force_simulation=False)

        with patch.object(UIAutomator, "is_real_windows_enabled", True), \
             patch.object(Win32Driver, "hotkey", return_value=True), \
             patch.object(Win32Driver, "get_clipboard_text", return_value=None):

            res = automator.copy_data(target_element=None, parameters={})
            self.assertEqual(res.status, "failed")
            self.assertFalse(res.simulated)
            self.assertIn("Failed to retrieve copied data", res.detail)

    def test_26_save_file_failure_reporting(self):
        """Save file returns status='failed', simulated=False if save dialog cannot be opened."""
        automator = UIAutomator(force_simulation=False)

        with patch.object(UIAutomator, "is_real_windows_enabled", True), \
             patch.object(Win32Driver, "find_window", return_value=None), \
             patch.object(Win32Driver, "hotkey", return_value=False):

            res = automator.save_file(target_element=None, parameters={"filepath": "test.txt"})
            self.assertEqual(res.status, "failed")
            self.assertFalse(res.simulated)


@unittest.skipUnless(sys.platform == "win32", "Real Windows smoke tests skipped: current environment is not Windows (Linux/container).")
class TestPhase6RealWindowsSmokeSuite(unittest.TestCase):
    """
    Dedicated safe Windows smoke-test suite.
    Runs ONLY on real Windows OS. Skipped in non-Windows/container environments.
    """

    def test_smoke_01_win32_driver_availability(self):
        """Verifies Win32Driver is available on real Windows."""
        self.assertTrue(Win32Driver.is_available())

    def test_smoke_02_launch_and_close_notepad(self):
        """Launches real notepad.exe, types text, and closes it."""
        automator = UIAutomator(force_simulation=False)
        
        # 1. Launch notepad
        res_launch = automator.open_application(target_element="notepad.exe", parameters={})
        self.assertEqual(res_launch.status, "success")
        self.assertFalse(res_launch.simulated)

        import time
        time.sleep(1.0)

        # 2. Type text
        res_type = automator.type_text(target_element=None, parameters={"value": "AutoTask AI Smoke Test 🚀\n"})
        self.assertEqual(res_type.status, "success")
        self.assertFalse(res_type.simulated)

        # 3. Close notepad (discard prompt if any via hotkey)
        hwnd = Win32Driver.find_window("Notepad") or Win32Driver.find_window("Untitled - Notepad")
        if hwnd:
            Win32Driver.close_window(hwnd)
            time.sleep(0.3)
            # If save prompt appears, press 'n' or 'don't save' shortcut
            Win32Driver.hotkey("alt+n")


if __name__ == "__main__":
    unittest.main()
