"""
UI Automator for Phase 6 Execution Engine.
Provides deterministic desktop interaction primitives with strict real vs. simulated separation.
Uses Win32Driver for real native Windows OS interactions and explicit simulation fallback.
"""
import sys
import time
import logging
from typing import Dict, Any, Optional
from dataclasses import dataclass, asdict

from agent.execution.win32_driver import Win32Driver

logger = logging.getLogger("agent.execution.ui_automator")


@dataclass
class AutomatorResult:
    """Structured result returned from UI Automator primitives."""
    status: str  # "success", "simulated", "failed"
    simulated: bool
    action: str
    target: Optional[str]
    parameters: Dict[str, Any]
    detail: str
    error: Optional[str] = None
    duration_ms: float = 0.0

    def to_dict(self) -> Dict[str, Any]:
        return asdict(self)


class UIAutomator:
    """
    Executes automated UI desktop actions.
    Explicitly distinguishes between real native OS executions (status='success', simulated=False)
    and simulated executions (status='simulated', simulated=True).
    """

    def __init__(self, force_simulation: bool = False):
        self.force_simulation = force_simulation
        self.is_windows = sys.platform == "win32"

    @property
    def is_real_windows_enabled(self) -> bool:
        """Returns True if and only if executing on real Windows and simulation is not forced."""
        return self.is_windows and not self.force_simulation and Win32Driver.is_available()

    def execute(
        self,
        action_name: str,
        target_element: Optional[str] = None,
        parameters: Optional[Dict[str, Any]] = None
    ) -> AutomatorResult:
        """Dispatches an action to its corresponding handler method."""
        if parameters is None:
            parameters = {}

        t_start = time.perf_counter()
        action_norm = action_name.lower().strip().replace(" ", "_")

        # Map to handler
        handler = getattr(self, action_norm, None)
        if not handler:
            # Fallback to general interaction if not specifically named
            handler = self.interact_element

        try:
            res = handler(target_element=target_element, parameters=parameters)
            duration_ms = round((time.perf_counter() - t_start) * 1000, 2)
            res.duration_ms = duration_ms
            return res
        except Exception as e:
            duration_ms = round((time.perf_counter() - t_start) * 1000, 2)
            logger.exception("Error executing action '%s': %s", action_name, e)
            return AutomatorResult(
                status="failed",
                simulated=False,
                action=action_name,
                target=target_element,
                parameters=self._sanitize_params(parameters),
                detail=f"Action execution error: {str(e)}",
                error=str(e),
                duration_ms=duration_ms
            )

    def _sanitize_params(self, params: Dict[str, Any]) -> Dict[str, Any]:
        """Masks sensitive parameters like passwords if present."""
        sanitized = {}
        for k, v in params.items():
            if any(s in str(k).lower() for s in ["password", "secret", "token", "auth_key", "credential"]):
                sanitized[k] = "********"
            else:
                sanitized[k] = v
        return sanitized

    # -------------------------------------------------------------
    # 1. Application & Window Management
    # -------------------------------------------------------------

    def open_application(self, target_element: Optional[str], parameters: Dict[str, Any]) -> AutomatorResult:
        app_name = parameters.get("application") or target_element or "notepad.exe"
        
        if self.is_real_windows_enabled:
            try:
                import ctypes
                args = parameters.get("args")
                working_dir = parameters.get("working_dir")
                ret = ctypes.windll.shell32.ShellExecuteW(None, "open", str(app_name), args, working_dir, 1)
                if ret > 32:  # ShellExecute returns > 32 on success
                    time.sleep(0.5)  # Allow process window to spawn
                    return AutomatorResult(
                        status="success",
                        simulated=False,
                        action="open_application",
                        target=target_element,
                        parameters=self._sanitize_params(parameters),
                        detail=f"Successfully launched native application '{app_name}' via ShellExecute (code {ret})."
                    )
                else:
                    return AutomatorResult(
                        status="failed",
                        simulated=False,
                        action="open_application",
                        target=target_element,
                        parameters=self._sanitize_params(parameters),
                        detail=f"ShellExecute failed with return code {ret} for application '{app_name}'.",
                        error=f"ShellExecute error code: {ret}"
                    )
            except Exception as e:
                logger.warning("Native open_application failed: %s", e)
                return AutomatorResult(
                    status="failed",
                    simulated=False,
                    action="open_application",
                    target=target_element,
                    parameters=self._sanitize_params(parameters),
                    detail=f"Native application launch failed: {str(e)}",
                    error=str(e)
                )

        # Simulation Mode
        time.sleep(0.1)
        return AutomatorResult(
            status="simulated",
            simulated=True,
            action="open_application",
            target=target_element,
            parameters=self._sanitize_params(parameters),
            detail=f"Simulated launch for application '{app_name}'."
        )

    def launch_app(self, target_element: Optional[str], parameters: Dict[str, Any]) -> AutomatorResult:
        return self.open_application(target_element, parameters)

    def close_application(self, target_element: Optional[str], parameters: Dict[str, Any]) -> AutomatorResult:
        app_name = parameters.get("application") or parameters.get("window_title") or target_element or "Application"
        
        if self.is_real_windows_enabled:
            hwnd = Win32Driver.find_window(str(app_name))
            if hwnd:
                if Win32Driver.close_window(hwnd):
                    return AutomatorResult(
                        status="success",
                        simulated=False,
                        action="close_application",
                        target=target_element,
                        parameters=self._sanitize_params(parameters),
                        detail=f"Closed native window '{app_name}' (hwnd: {hwnd})."
                    )
            return AutomatorResult(
                status="failed",
                simulated=False,
                action="close_application",
                target=target_element,
                parameters=self._sanitize_params(parameters),
                detail=f"Window or process '{app_name}' could not be located to close.",
                error=f"Window '{app_name}' not found."
            )

        time.sleep(0.1)
        return AutomatorResult(
            status="simulated",
            simulated=True,
            action="close_application",
            target=target_element,
            parameters=self._sanitize_params(parameters),
            detail=f"Simulated close for application '{app_name}'."
        )

    def switch_window(self, target_element: Optional[str], parameters: Dict[str, Any]) -> AutomatorResult:
        win_title = parameters.get("window_title") or parameters.get("title") or target_element or "Target Window"
        if self.is_real_windows_enabled:
            hwnd = Win32Driver.find_window(str(win_title))
            if hwnd:
                if Win32Driver.activate_window(hwnd):
                    return AutomatorResult(
                        status="success",
                        simulated=False,
                        action="switch_window",
                        target=target_element,
                        parameters=self._sanitize_params(parameters),
                        detail=f"Brought window '{win_title}' to foreground (hwnd: {hwnd})."
                    )
            return AutomatorResult(
                status="failed",
                simulated=False,
                action="switch_window",
                target=target_element,
                parameters=self._sanitize_params(parameters),
                detail=f"Window matching query '{win_title}' could not be located.",
                error=f"Window '{win_title}' not found."
            )

        time.sleep(0.05)
        return AutomatorResult(
            status="simulated",
            simulated=True,
            action="switch_window",
            target=target_element,
            parameters=self._sanitize_params(parameters),
            detail=f"Simulated switch focus to window '{win_title}'."
        )

    # -------------------------------------------------------------
    # 2. Mouse & Click Primitives
    # -------------------------------------------------------------

    def click_element(self, target_element: Optional[str], parameters: Dict[str, Any]) -> AutomatorResult:
        if self.is_real_windows_enabled:
            # 1. Check direct coordinates
            if "x" in parameters and "y" in parameters:
                x, y = int(parameters["x"]), int(parameters["y"])
                if Win32Driver.mouse_click(x, y):
                    return AutomatorResult(
                        status="success",
                        simulated=False,
                        action="click_element",
                        target=target_element,
                        parameters=self._sanitize_params(parameters),
                        detail=f"Dispatched native mouse click at coordinate ({x}, {y})."
                    )
            # 2. Locate semantic UI element
            target_name = target_element or parameters.get("element_name")
            if target_name:
                coords = Win32Driver.find_child_element(None, target_name)
                if coords:
                    cx, cy = coords
                    if Win32Driver.mouse_click(cx, cy):
                        return AutomatorResult(
                            status="success",
                            simulated=False,
                            action="click_element",
                            target=target_element,
                            parameters=self._sanitize_params(parameters),
                            detail=f"Located and clicked UI element '{target_name}' at screen center ({cx}, {cy})."
                        )
                # Failed to locate UI element
                return AutomatorResult(
                    status="failed",
                    simulated=False,
                    action="click_element",
                    target=target_element,
                    parameters=self._sanitize_params(parameters),
                    detail=f"UI element '{target_name}' could not be located in active window.",
                    error=f"UI element '{target_name}' could not be located."
                )

            # Default click at current position
            if Win32Driver.mouse_click():
                return AutomatorResult(
                    status="success",
                    simulated=False,
                    action="click_element",
                    target=target_element,
                    parameters=self._sanitize_params(parameters),
                    detail="Dispatched native mouse click at current cursor position."
                )

        # Simulation Mode
        time.sleep(0.1)
        target_desc = target_element or parameters.get("element_name") or f"({parameters.get('x', 0)}, {parameters.get('y', 0)})"
        return AutomatorResult(
            status="simulated",
            simulated=True,
            action="click_element",
            target=target_element,
            parameters=self._sanitize_params(parameters),
            detail=f"Simulated click on UI element '{target_desc}'."
        )

    def click_button(self, target_element: Optional[str], parameters: Dict[str, Any]) -> AutomatorResult:
        return self.click_element(target_element, parameters)

    def double_click(self, target_element: Optional[str], parameters: Dict[str, Any]) -> AutomatorResult:
        if self.is_real_windows_enabled:
            if "x" in parameters and "y" in parameters:
                x, y = int(parameters["x"]), int(parameters["y"])
                if Win32Driver.mouse_double_click(x, y):
                    return AutomatorResult(
                        status="success",
                        simulated=False,
                        action="double_click",
                        target=target_element,
                        parameters=self._sanitize_params(parameters),
                        detail=f"Dispatched native double click at coordinate ({x}, {y})."
                    )
            target_name = target_element or parameters.get("element_name")
            if target_name:
                coords = Win32Driver.find_child_element(None, target_name)
                if coords:
                    cx, cy = coords
                    if Win32Driver.mouse_double_click(cx, cy):
                        return AutomatorResult(
                            status="success",
                            simulated=False,
                            action="double_click",
                            target=target_element,
                            parameters=self._sanitize_params(parameters),
                            detail=f"Located and double-clicked UI element '{target_name}' at ({cx}, {cy})."
                        )
                return AutomatorResult(
                    status="failed",
                    simulated=False,
                    action="double_click",
                    target=target_element,
                    parameters=self._sanitize_params(parameters),
                    detail=f"UI element '{target_name}' could not be located.",
                    error=f"UI element '{target_name}' could not be located."
                )

            if Win32Driver.mouse_double_click():
                return AutomatorResult(
                    status="success",
                    simulated=False,
                    action="double_click",
                    target=target_element,
                    parameters=self._sanitize_params(parameters),
                    detail="Dispatched native double click at current cursor position."
                )

        time.sleep(0.1)
        target_desc = target_element or parameters.get("element_name") or "Element"
        return AutomatorResult(
            status="simulated",
            simulated=True,
            action="double_click",
            target=target_element,
            parameters=self._sanitize_params(parameters),
            detail=f"Simulated double-click on UI element '{target_desc}'."
        )

    def right_click(self, target_element: Optional[str], parameters: Dict[str, Any]) -> AutomatorResult:
        if self.is_real_windows_enabled:
            if "x" in parameters and "y" in parameters:
                x, y = int(parameters["x"]), int(parameters["y"])
                if Win32Driver.mouse_right_click(x, y):
                    return AutomatorResult(
                        status="success",
                        simulated=False,
                        action="right_click",
                        target=target_element,
                        parameters=self._sanitize_params(parameters),
                        detail=f"Dispatched native right click at coordinate ({x}, {y})."
                    )
            target_name = target_element or parameters.get("element_name")
            if target_name:
                coords = Win32Driver.find_child_element(None, target_name)
                if coords:
                    cx, cy = coords
                    if Win32Driver.mouse_right_click(cx, cy):
                        return AutomatorResult(
                            status="success",
                            simulated=False,
                            action="right_click",
                            target=target_element,
                            parameters=self._sanitize_params(parameters),
                            detail=f"Located and right-clicked UI element '{target_name}' at ({cx}, {cy})."
                        )
                return AutomatorResult(
                    status="failed",
                    simulated=False,
                    action="right_click",
                    target=target_element,
                    parameters=self._sanitize_params(parameters),
                    detail=f"UI element '{target_name}' could not be located.",
                    error=f"UI element '{target_name}' could not be located."
                )

            if Win32Driver.mouse_right_click():
                return AutomatorResult(
                    status="success",
                    simulated=False,
                    action="right_click",
                    target=target_element,
                    parameters=self._sanitize_params(parameters),
                    detail="Dispatched native right click at current cursor position."
                )

        time.sleep(0.1)
        target_desc = target_element or parameters.get("element_name") or "Element"
        return AutomatorResult(
            status="simulated",
            simulated=True,
            action="right_click",
            target=target_element,
            parameters=self._sanitize_params(parameters),
            detail=f"Simulated context right-click on UI element '{target_desc}'."
        )

    def scroll(self, target_element: Optional[str], parameters: Dict[str, Any]) -> AutomatorResult:
        direction = parameters.get("direction", "down")
        amount = int(parameters.get("amount") or parameters.get("clicks") or 3)
        
        if self.is_real_windows_enabled:
            if Win32Driver.mouse_scroll(direction=direction, amount=amount):
                return AutomatorResult(
                    status="success",
                    simulated=False,
                    action="scroll",
                    target=target_element,
                    parameters=self._sanitize_params(parameters),
                    detail=f"Dispatched native mouse wheel scroll {direction} by {amount} clicks."
                )

        time.sleep(0.05)
        return AutomatorResult(
            status="simulated",
            simulated=True,
            action="scroll",
            target=target_element,
            parameters=self._sanitize_params(parameters),
            detail=f"Simulated scroll {direction} on '{target_element or 'viewport'}'."
        )

    # -------------------------------------------------------------
    # 3. Keyboard & Text Input Primitives
    # -------------------------------------------------------------

    def type_text(self, target_element: Optional[str], parameters: Dict[str, Any]) -> AutomatorResult:
        text_val = parameters.get("value") or parameters.get("text") or parameters.get("entered_value") or ""
        
        if self.is_real_windows_enabled:
            # If target specified, try to focus it. If not found, fail immediately.
            if target_element:
                coords = Win32Driver.find_child_element(None, target_element)
                if coords:
                    if not Win32Driver.mouse_click(coords[0], coords[1]):
                        return AutomatorResult(
                            status="failed",
                            simulated=False,
                            action="type_text",
                            target=target_element,
                            parameters=self._sanitize_params(parameters),
                            detail=f"Failed to focus target UI element '{target_element}'.",
                            error=f"Focus failed on '{target_element}'"
                        )
                    time.sleep(0.05)
                else:
                    return AutomatorResult(
                        status="failed",
                        simulated=False,
                        action="type_text",
                        target=target_element,
                        parameters=self._sanitize_params(parameters),
                        detail=f"Target UI element '{target_element}' could not be located in active window.",
                        error=f"UI element '{target_element}' not found."
                    )

            if parameters.get("clear_first"):
                if not Win32Driver.clear_text():
                    return AutomatorResult(
                        status="failed",
                        simulated=False,
                        action="type_text",
                        target=target_element,
                        parameters=self._sanitize_params(parameters),
                        detail="Failed to clear text prior to typing.",
                        error="Clear text failed."
                    )
                time.sleep(0.02)

            if Win32Driver.type_text(str(text_val)):
                if parameters.get("press_enter"):
                    Win32Driver.press_key("enter")

                return AutomatorResult(
                    status="success",
                    simulated=False,
                    action="type_text",
                    target=target_element,
                    parameters=self._sanitize_params(parameters),
                    detail=f"Successfully typed {len(str(text_val))} characters into active control via SendInput."
                )
            else:
                return AutomatorResult(
                    status="failed",
                    simulated=False,
                    action="type_text",
                    target=target_element,
                    parameters=self._sanitize_params(parameters),
                    detail="Failed to send keyboard input via SendInput.",
                    error="SendInput keyboard error."
                )

        time.sleep(0.1)
        target_desc = target_element or "Active Field"
        return AutomatorResult(
            status="simulated",
            simulated=True,
            action="type_text",
            target=target_element,
            parameters=self._sanitize_params(parameters),
            detail=f"Simulated typing text into '{target_desc}'."
        )

    def input_text(self, target_element: Optional[str], parameters: Dict[str, Any]) -> AutomatorResult:
        return self.type_text(target_element, parameters)

    def clear_text(self, target_element: Optional[str], parameters: Dict[str, Any]) -> AutomatorResult:
        if self.is_real_windows_enabled:
            if target_element:
                coords = Win32Driver.find_child_element(None, target_element)
                if coords:
                    if not Win32Driver.mouse_click(coords[0], coords[1]):
                        return AutomatorResult(
                            status="failed",
                            simulated=False,
                            action="clear_text",
                            target=target_element,
                            parameters=self._sanitize_params(parameters),
                            detail=f"Failed to focus target UI element '{target_element}'.",
                            error=f"Focus failed on '{target_element}'"
                        )
                    time.sleep(0.05)
                else:
                    return AutomatorResult(
                        status="failed",
                        simulated=False,
                        action="clear_text",
                        target=target_element,
                        parameters=self._sanitize_params(parameters),
                        detail=f"Target UI element '{target_element}' could not be located in active window.",
                        error=f"UI element '{target_element}' not found."
                    )

            if Win32Driver.clear_text():
                return AutomatorResult(
                    status="success",
                    simulated=False,
                    action="clear_text",
                    target=target_element,
                    parameters=self._sanitize_params(parameters),
                    detail="Cleared text in active control via native Ctrl+A + Backspace."
                )
            else:
                return AutomatorResult(
                    status="failed",
                    simulated=False,
                    action="clear_text",
                    target=target_element,
                    parameters=self._sanitize_params(parameters),
                    detail="Failed to clear text via SendInput.",
                    error="Clear text SendInput error."
                )

        time.sleep(0.05)
        target_desc = target_element or "Active Field"
        return AutomatorResult(
            status="simulated",
            simulated=True,
            action="clear_text",
            target=target_element,
            parameters=self._sanitize_params(parameters),
            detail=f"Simulated text clear on '{target_desc}'."
        )

    def press_key(self, target_element: Optional[str], parameters: Dict[str, Any]) -> AutomatorResult:
        key_val = parameters.get("key") or parameters.get("keys") or target_element or "Enter"
        
        if self.is_real_windows_enabled:
            if Win32Driver.press_key(str(key_val)):
                return AutomatorResult(
                    status="success",
                    simulated=False,
                    action="press_key",
                    target=target_element,
                    parameters=self._sanitize_params(parameters),
                    detail=f"Dispatched native keypress for '{key_val}' via SendInput."
                )
            else:
                return AutomatorResult(
                    status="failed",
                    simulated=False,
                    action="press_key",
                    target=target_element,
                    parameters=self._sanitize_params(parameters),
                    detail=f"Unsupported or failed virtual key: '{key_val}'.",
                    error=f"Unsupported key: {key_val}"
                )

        time.sleep(0.05)
        return AutomatorResult(
            status="simulated",
            simulated=True,
            action="press_key",
            target=target_element,
            parameters=self._sanitize_params(parameters),
            detail=f"Simulated keypress: '{key_val}'."
        )

    def hotkey(self, target_element: Optional[str], parameters: Dict[str, Any]) -> AutomatorResult:
        keys_val = parameters.get("keys") or parameters.get("hotkey") or parameters.get("combo") or target_element or "ctrl+s"
        
        if self.is_real_windows_enabled:
            if Win32Driver.hotkey(str(keys_val)):
                return AutomatorResult(
                    status="success",
                    simulated=False,
                    action="hotkey",
                    target=target_element,
                    parameters=self._sanitize_params(parameters),
                    detail=f"Dispatched native hotkey sequence '{keys_val}' via SendInput."
                )
            else:
                return AutomatorResult(
                    status="failed",
                    simulated=False,
                    action="hotkey",
                    target=target_element,
                    parameters=self._sanitize_params(parameters),
                    detail=f"Failed to execute hotkey combo '{keys_val}'.",
                    error=f"Invalid hotkey combo: {keys_val}"
                )

        time.sleep(0.05)
        return AutomatorResult(
            status="simulated",
            simulated=True,
            action="hotkey",
            target=target_element,
            parameters=self._sanitize_params(parameters),
            detail=f"Simulated hotkey sequence: '{keys_val}'."
        )

    # -------------------------------------------------------------
    # 4. File / Clipboard / General Interaction
    # -------------------------------------------------------------

    def save_file(self, target_element: Optional[str], parameters: Dict[str, Any]) -> AutomatorResult:
        filepath = parameters.get("filepath") or parameters.get("filename") or parameters.get("path") or target_element or "document.txt"
        
        if self.is_real_windows_enabled:
            # 1. Trigger Save dialog if not already open
            dialog_hwnd = Win32Driver.find_window("Save") or Win32Driver.find_window("Save As")
            if not dialog_hwnd:
                if not Win32Driver.hotkey("ctrl+s"):
                    return AutomatorResult(
                        status="failed",
                        simulated=False,
                        action="save_file",
                        target=target_element,
                        parameters=self._sanitize_params(parameters),
                        detail="Failed to send Ctrl+S shortcut to open save dialog.",
                        error="Ctrl+S SendInput failed."
                    )
                for _ in range(15):
                    time.sleep(0.1)
                    dialog_hwnd = Win32Driver.find_window("Save") or Win32Driver.find_window("Save As")
                    if dialog_hwnd:
                        break

            if dialog_hwnd:
                if not Win32Driver.activate_window(dialog_hwnd):
                    return AutomatorResult(
                        status="failed",
                        simulated=False,
                        action="save_file",
                        target=target_element,
                        parameters=self._sanitize_params(parameters),
                        detail=f"Failed to activate save dialog window (hwnd: {dialog_hwnd}).",
                        error="Activate save dialog failed."
                    )
                time.sleep(0.1)
                
                edit_coords = Win32Driver.find_child_element(dialog_hwnd, "edit") or Win32Driver.find_child_element(dialog_hwnd, "file name")
                if edit_coords:
                    Win32Driver.mouse_click(edit_coords[0], edit_coords[1])
                    time.sleep(0.05)

                if not Win32Driver.clear_text():
                    return AutomatorResult(
                        status="failed",
                        simulated=False,
                        action="save_file",
                        target=target_element,
                        parameters=self._sanitize_params(parameters),
                        detail="Failed to clear existing filename in save dialog.",
                        error="Clear text in save dialog failed."
                    )

                if not Win32Driver.type_text(str(filepath)):
                    return AutomatorResult(
                        status="failed",
                        simulated=False,
                        action="save_file",
                        target=target_element,
                        parameters=self._sanitize_params(parameters),
                        detail=f"Failed to type filepath '{filepath}' into save dialog.",
                        error="Type filepath failed."
                    )

                time.sleep(0.1)
                if not Win32Driver.press_key("enter"):
                    return AutomatorResult(
                        status="failed",
                        simulated=False,
                        action="save_file",
                        target=target_element,
                        parameters=self._sanitize_params(parameters),
                        detail="Failed to submit save dialog via Enter key.",
                        error="Enter key SendInput failed."
                    )

                time.sleep(0.3)
                return AutomatorResult(
                    status="success",
                    simulated=False,
                    action="save_file",
                    target=target_element,
                    parameters=self._sanitize_params(parameters),
                    detail=f"Executed native save dialog interaction for filepath '{filepath}'."
                )
            else:
                return AutomatorResult(
                    status="failed",
                    simulated=False,
                    action="save_file",
                    target=target_element,
                    parameters=self._sanitize_params(parameters),
                    detail="Save file dialog could not be located or opened.",
                    error="Save dialog not found."
                )

        time.sleep(0.1)
        return AutomatorResult(
            status="simulated",
            simulated=True,
            action="save_file",
            target=target_element,
            parameters=self._sanitize_params(parameters),
            detail=f"Simulated file save for target '{filepath}'."
        )

    def copy_data(self, target_element: Optional[str], parameters: Dict[str, Any]) -> AutomatorResult:
        if self.is_real_windows_enabled:
            if target_element:
                coords = Win32Driver.find_child_element(None, target_element)
                if coords:
                    if not Win32Driver.mouse_click(coords[0], coords[1]):
                        return AutomatorResult(
                            status="failed",
                            simulated=False,
                            action="copy_data",
                            target=target_element,
                            parameters=self._sanitize_params(parameters),
                            detail=f"Failed to focus target UI element '{target_element}'.",
                            error=f"Focus failed on '{target_element}'"
                        )
                    time.sleep(0.05)
                else:
                    return AutomatorResult(
                        status="failed",
                        simulated=False,
                        action="copy_data",
                        target=target_element,
                        parameters=self._sanitize_params(parameters),
                        detail=f"Target UI element '{target_element}' could not be located in active window.",
                        error=f"UI element '{target_element}' not found."
                    )

            if not Win32Driver.hotkey("ctrl+c"):
                return AutomatorResult(
                    status="failed",
                    simulated=False,
                    action="copy_data",
                    target=target_element,
                    parameters=self._sanitize_params(parameters),
                    detail="Failed to send Ctrl+C shortcut.",
                    error="Ctrl+C SendInput failed."
                )
            time.sleep(0.1)
            clip_text = Win32Driver.get_clipboard_text()
            if clip_text is None:
                return AutomatorResult(
                    status="failed",
                    simulated=False,
                    action="copy_data",
                    target=target_element,
                    parameters=self._sanitize_params(parameters),
                    detail="Failed to retrieve copied data from Windows clipboard.",
                    error="Clipboard read failed."
                )

            return AutomatorResult(
                status="success",
                simulated=False,
                action="copy_data",
                target=target_element,
                parameters=self._sanitize_params(parameters),
                detail=f"Dispatched native copy (Ctrl+C). Clipboard updated ({len(clip_text)} chars)."
            )

        time.sleep(0.05)
        return AutomatorResult(
            status="simulated",
            simulated=True,
            action="copy_data",
            target=target_element,
            parameters=self._sanitize_params(parameters),
            detail=f"Simulated copy data from '{target_element or 'selection'}' to clipboard."
        )

    def paste_data(self, target_element: Optional[str], parameters: Dict[str, Any]) -> AutomatorResult:
        val = parameters.get("value")
        if self.is_real_windows_enabled:
            if target_element:
                coords = Win32Driver.find_child_element(None, target_element)
                if coords:
                    if not Win32Driver.mouse_click(coords[0], coords[1]):
                        return AutomatorResult(
                            status="failed",
                            simulated=False,
                            action="paste_data",
                            target=target_element,
                            parameters=self._sanitize_params(parameters),
                            detail=f"Failed to focus target UI element '{target_element}'.",
                            error=f"Focus failed on '{target_element}'"
                        )
                    time.sleep(0.05)
                else:
                    return AutomatorResult(
                        status="failed",
                        simulated=False,
                        action="paste_data",
                        target=target_element,
                        parameters=self._sanitize_params(parameters),
                        detail=f"Target UI element '{target_element}' could not be located in active window.",
                        error=f"UI element '{target_element}' not found."
                    )

            if val is not None:
                if not Win32Driver.set_clipboard_text(str(val)):
                    return AutomatorResult(
                        status="failed",
                        simulated=False,
                        action="paste_data",
                        target=target_element,
                        parameters=self._sanitize_params(parameters),
                        detail="Failed to update Windows clipboard before paste.",
                        error="Set clipboard text failed."
                    )
                time.sleep(0.05)

            if not Win32Driver.hotkey("ctrl+v"):
                return AutomatorResult(
                    status="failed",
                    simulated=False,
                    action="paste_data",
                    target=target_element,
                    parameters=self._sanitize_params(parameters),
                    detail="Failed to send Ctrl+V shortcut.",
                    error="Ctrl+V SendInput failed."
                )

            return AutomatorResult(
                status="success",
                simulated=False,
                action="paste_data",
                target=target_element,
                parameters=self._sanitize_params(parameters),
                detail="Dispatched native paste (Ctrl+V) into active control."
            )

        time.sleep(0.05)
        return AutomatorResult(
            status="simulated",
            simulated=True,
            action="paste_data",
            target=target_element,
            parameters=self._sanitize_params(parameters),
            detail=f"Simulated paste data into '{target_element or 'active control'}'."
        )

    def select_option(self, target_element: Optional[str], parameters: Dict[str, Any]) -> AutomatorResult:
        option_val = parameters.get("option") or parameters.get("value") or "Option"
        if self.is_real_windows_enabled:
            target_name = target_element or parameters.get("element_name")
            if target_name:
                coords = Win32Driver.find_child_element(None, target_name)
                if coords:
                    Win32Driver.mouse_click(coords[0], coords[1])
                    time.sleep(0.05)
                    Win32Driver.type_text(str(option_val))
                    time.sleep(0.05)
                    Win32Driver.press_key("enter")
                    return AutomatorResult(
                        status="success",
                        simulated=False,
                        action="select_option",
                        target=target_element,
                        parameters=self._sanitize_params(parameters),
                        detail=f"Selected option '{option_val}' on UI control '{target_name}'."
                    )
            return AutomatorResult(
                status="failed",
                simulated=False,
                action="select_option",
                target=target_element,
                parameters=self._sanitize_params(parameters),
                detail=f"Select target '{target_name}' could not be located.",
                error=f"Element '{target_name}' not found."
            )

        time.sleep(0.1)
        return AutomatorResult(
            status="simulated",
            simulated=True,
            action="select_option",
            target=target_element,
            parameters=self._sanitize_params(parameters),
            detail=f"Simulated option selection '{option_val}' on '{target_element or 'Dropdown'}'."
        )

    def interact_element(self, target_element: Optional[str], parameters: Dict[str, Any]) -> AutomatorResult:
        if self.is_real_windows_enabled:
            if target_element:
                coords = Win32Driver.find_child_element(None, target_element)
                if coords:
                    Win32Driver.mouse_click(coords[0], coords[1])
                    return AutomatorResult(
                        status="success",
                        simulated=False,
                        action="interact_element",
                        target=target_element,
                        parameters=self._sanitize_params(parameters),
                        detail=f"Interacted with native UI element '{target_element}' at ({coords[0]}, {coords[1]})."
                    )
            return AutomatorResult(
                status="failed",
                simulated=False,
                action="interact_element",
                target=target_element,
                parameters=self._sanitize_params(parameters),
                detail=f"UI element '{target_element}' could not be located.",
                error=f"Element '{target_element}' not found."
            )

        time.sleep(0.1)
        return AutomatorResult(
            status="simulated",
            simulated=True,
            action="interact_element",
            target=target_element,
            parameters=self._sanitize_params(parameters),
            detail=f"Simulated UI element interaction with '{target_element or 'Control'}'."
        )

    def wait_condition(self, target_element: Optional[str], parameters: Dict[str, Any]) -> AutomatorResult:
        dur = float(parameters.get("duration_sec") or parameters.get("seconds") or 0.2)
        dur = min(max(dur, 0.05), 5.0)
        time.sleep(dur)

        if self.is_real_windows_enabled:
            return AutomatorResult(
                status="success",
                simulated=False,
                action="wait_condition",
                target=target_element,
                parameters=self._sanitize_params(parameters),
                detail=f"Executed real pause for {dur} seconds."
            )

        return AutomatorResult(
            status="simulated",
            simulated=True,
            action="wait_condition",
            target=target_element,
            parameters=self._sanitize_params(parameters),
            detail=f"Simulated wait for condition (duration: {dur}s)."
        )


# Singleton instance
ui_automator = UIAutomator()
