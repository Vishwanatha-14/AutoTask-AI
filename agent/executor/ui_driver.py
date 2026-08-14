import logging
from typing import Dict, Any, Optional
from agent.execution.ui_automator import ui_automator

logger = logging.getLogger("agent.executor.ui_driver")

class UIDriver:
    """Executes automated UI desktop actions via the Phase 6 UI Automator."""
    
    @staticmethod
    def execute_action(action_name: str, target_element: Optional[str], parameters: Dict[str, Any]) -> Dict[str, Any]:
        """Dispatches action execution to Phase 6 UIAutomator."""
        logger.info("UIDriver executing action '%s' on target '%s'", action_name, target_element)
        result = ui_automator.execute(action_name, target_element, parameters)
        return result.to_dict()


