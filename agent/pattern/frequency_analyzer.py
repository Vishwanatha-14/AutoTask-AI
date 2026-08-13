import logging
from typing import Dict, Any, List
from agent.pattern.sequence_miner import RawSequencePattern
from agent.config import settings

logger = logging.getLogger("agent.pattern.frequency_analyzer")

# High Risk Keywords
HIGH_RISK_KEYWORDS = ["delete", "remove", "drop", "terminate", "format", "shutdown", "submit_payment", "transfer"]
MEDIUM_RISK_KEYWORDS = ["submit", "send", "save_as", "overwrite", "upload", "export"]

class FrequencyAnalyzer:
    @staticmethod
    def calculate_confidence(count: int, sequence_length: int) -> float:
        """Calculates confidence score (0.0 to 1.0) based on frequency and sequence complexity."""
        base_score = min(0.50 + (count * 0.15), 0.85)
        length_bonus = min(sequence_length * 0.03, 0.12)
        return round(min(base_score + length_bonus, 0.99), 2)

    @staticmethod
    def evaluate_risk(events: List[Dict[str, Any]]) -> str:
        """Determines potential risk level ('low', 'medium', 'high') of executing workflow steps."""
        has_high = False
        has_medium = False

        for evt in events:
            action = evt.get("action_type", "").lower()
            element = (evt.get("element_name") or "").lower()
            combined = f"{action} {element}"

            if any(kw in combined for kw in HIGH_RISK_KEYWORDS):
                has_high = True
            elif any(kw in combined for kw in MEDIUM_RISK_KEYWORDS):
                has_medium = True

        if has_high:
            return "high"
        if has_medium:
            return "medium"
        return "low"

    @staticmethod
    def qualifies_for_suggestion(confidence_score: float) -> bool:
        return confidence_score >= settings.threshold_suggest

    @staticmethod
    def qualifies_for_auto_execution(confidence_score: float, risk_level: str) -> bool:
        if risk_level != "low":
            return False
        return confidence_score >= settings.threshold_auto_execute
