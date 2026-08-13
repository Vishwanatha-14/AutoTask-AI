import re
import logging
from typing import Dict, Any, Optional
from agent.config import settings

logger = logging.getLogger("agent.observer.privacy_filter")

# Sensitivity Regex Patterns
PASSWORD_PATTERN = re.compile(r"(?i)(password|passcode|secret|api_key|token|auth_key|pin|ssn|credit_card)")
CREDIT_CARD_PATTERN = re.compile(r"\b(?:\d[ -]*?){13,16}\b")
SSN_PATTERN = re.compile(r"\b\d{3}-\d{2}-\d{4}\b")
EMAIL_PATTERN = re.compile(r"[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}")

class PrivacyFilter:
    @staticmethod
    def is_app_ignored(app_name: str) -> bool:
        """Check if application executable or name is in privacy blocklist."""
        if not app_name:
            return False
        app_lower = app_name.lower()
        for ignored in settings.ignored_apps:
            if ignored.lower() in app_lower:
                return True
        return False

    @staticmethod
    def redact_text(text: Optional[str]) -> str:
        """Mask potential passwords, SSNs, and credit card numbers from UI text inputs."""
        if not text:
            return ""
        
        # Mask credit card numbers
        redacted = CREDIT_CARD_PATTERN.sub("[REDACTED_CARD]", text)
        # Mask SSNs
        redacted = SSN_PATTERN.sub("[REDACTED_SSN]", redacted)
        
        return redacted

    @staticmethod
    def sanitize_event_payload(app_name: str, element_name: Optional[str], value: Optional[str], context: Dict[str, Any]) -> Dict[str, Any]:
        """Sanitize an entire event payload before processing."""
        is_sensitive = False
        sensitivity_reason = "normal"

        if PrivacyFilter.is_app_ignored(app_name):
            return {
                "ignored": True,
                "reason": f"Application '{app_name}' is in privacy blocklist.",
                "sensitivity": "blocked"
            }

        # Check if element field suggests a password/secret
        if element_name and PASSWORD_PATTERN.search(element_name):
            is_sensitive = True
            sensitivity_reason = "sensitive_input_field"
            value = "[REDACTED_SECRET]"

        # Redact raw input text value
        if value:
            sanitized_val = PrivacyFilter.redact_text(value)
            if sanitized_val != value:
                is_sensitive = True
                sensitivity_reason = "pattern_match_redacted"
            value = sanitized_val

        # Sanitize context dictionary values
        sanitized_context = {}
        for k, v in context.items():
            if isinstance(v, str):
                sanitized_context[k] = PrivacyFilter.redact_text(v)
            else:
                sanitized_context[k] = v

        return {
            "ignored": False,
            "sensitivity": sensitivity_reason if is_sensitive else "normal",
            "element_name": element_name,
            "value": value,
            "context": sanitized_context
        }
