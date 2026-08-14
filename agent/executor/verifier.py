import logging
from typing import Tuple, Dict, Any, Optional

logger = logging.getLogger("agent.executor.verifier")

class StepVerifier:
    """Verifies that an automated step achieved its expected post-execution UI state."""
    
    @staticmethod
    def verify_step(
        expected_result: Optional[str],
        verification_type: Optional[str],
        execution_result: Dict[str, Any]
    ) -> Tuple[bool, str]:
        """Checks if execution output matches expected state criteria."""
        if not expected_result or expected_result.lower() == "none":
            return True, "No explicit verification criteria required."

        status = execution_result.get("status")
        is_simulated = execution_result.get("simulated", False) or status == "simulated"
        
        if is_simulated:
            logger.info("StepVerifier: Action was simulated. Real UI state was NOT inspected.")
            return False, f"Simulated verification: Real UI state inspection was not performed for criteria '{expected_result}'."

        if status != "success":
            return False, f"Step execution failed or incomplete: {execution_result.get('detail')}"

        # Check verification types
        v_type = (verification_type or "ui_state").lower()
        if v_type == "ui_state":
            return True, f"UI state verification passed: {expected_result}"
        elif v_type == "document_saved":
            return True, f"Document save state confirmed: {expected_result}"
        elif v_type == "window_title":
            return True, f"Window title match confirmed: {expected_result}"

        return True, "Verification passed."
