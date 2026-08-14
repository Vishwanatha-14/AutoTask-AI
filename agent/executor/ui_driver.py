import sys
import time
import logging
from typing import Dict, Any, Optional

logger = logging.getLogger("agent.executor.ui_driver")

class UIDriver:
    """Executes automated UI desktop actions (clicks, keyboard input, app launching)."""
    
    @staticmethod
    def execute_action(action_name: str, target_element: Optional[str], parameters: Dict[str, Any]) -> Dict[str, Any]:
        """Dispatches action execution to native Win32/GUI handler or simulated driver."""
        action = action_name.lower().strip()
        logger.info("UIDriver executing action '%s' on target '%s'", action, target_element)

        if sys.platform == "win32":
            try:
                import ctypes
                # Windows UI action implementation
                if "open" in action:
                    app_name = parameters.get("application") or target_element or "notepad.exe"
                    ctypes.windll.shell32.ShellExecuteW(None, "open", app_name, None, None, 1)
                    return {"status": "success", "action": action, "target": target_element, "detail": f"Launched application '{app_name}' via ShellExecute."}
            except Exception as e:
                logger.debug("Win32 direct action fallback: %s", e)

        # Cross-platform simulated desktop driver
        time.sleep(0.3) # Simulate interaction delay
        
        if "open" in action or "launch" in action:
            return {
                "status": "simulated",
                "simulated": True,
                "action": action_name,
                "target": target_element,
                "detail": f"Simulated application launch for '{target_element or 'Application'}'"
            }
        elif "click" in action or "choose" in action:
            return {
                "status": "simulated",
                "simulated": True,
                "action": action_name,
                "target": target_element,
                "detail": f"Simulated UI click on control '{target_element}'"
            }
        elif "type" in action or "input" in action:
            text = parameters.get("value") or parameters.get("entered_value") or "Sample Input"
            return {
                "status": "simulated",
                "simulated": True,
                "action": action_name,
                "target": target_element,
                "detail": f"Simulated text typing into '{target_element}'"
            }
        elif "save" in action:
            return {
                "status": "simulated",
                "simulated": True,
                "action": action_name,
                "target": target_element,
                "detail": f"Simulated file save action for '{target_element}'"
            }
        else:
            return {
                "status": "simulated",
                "simulated": True,
                "action": action_name,
                "target": target_element,
                "detail": f"Simulated UI interaction for '{target_element}'"
            }

