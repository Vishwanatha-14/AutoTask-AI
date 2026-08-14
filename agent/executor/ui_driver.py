import logging
from typing import Dict, Any, Optional
from agent.execution.ui_automator import UIAutomator, ui_automator

logger = logging.getLogger("agent.executor.ui_driver")

_simulation_automator = UIAutomator(force_simulation=True)

class UIDriver:
    """Executes automated UI desktop actions in simulation mode via UIAutomator."""
    
    @staticmethod
    def execute_action(
        action_name: str,
        target_element: Optional[str],
        parameters: Dict[str, Any],
        simulation_mode: bool = True
    ) -> Dict[str, Any]:
        """Dispatches action execution to UIAutomator (defaults to deterministic simulation mode)."""
        logger.info("UIDriver executing action '%s' on target '%s' (simulation=%s)", action_name, target_element, simulation_mode)
        automator = _simulation_automator if simulation_mode else ui_automator
        result = automator.execute(action_name, target_element, parameters)
        return result.to_dict()



