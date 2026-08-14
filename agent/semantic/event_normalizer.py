import uuid
import logging
from typing import Dict, Any, Optional
from agent.memory.models import SemanticEvent, TargetElement
from agent.observer.input_listener import RawUIEvent

logger = logging.getLogger("agent.semantic.normalizer")

ACTION_MAPPINGS = {
    "CLICK": "CLICK_BUTTON",
    "DOUBLE_CLICK": "OPEN_ITEM",
    "INPUT": "TYPE_TEXT",
    "SHORTCUT_CTRL_S": "SAVE_FILE",
    "SHORTCUT_CTRL_C": "COPY_CONTENT",
    "SHORTCUT_CTRL_V": "PASTE_CONTENT",
    "SELECT": "CHOOSE_OPTION",
}

class EventNormalizer:
    @staticmethod
    def normalize(raw_event: RawUIEvent, sanitized_data: Dict[str, Any]) -> SemanticEvent:
        """Transforms a raw low-level input event into a standardized SemanticEvent."""
        event_id = f"evt_{uuid.uuid4().hex[:10]}"
        
        # Map raw action to high-level semantic intent action
        action_type = ACTION_MAPPINGS.get(raw_event.action.upper(), raw_event.action.upper())
        
        # Extract target element metadata
        target = TargetElement(
            type=raw_event.element_type or "element",
            name=sanitized_data.get("element_name") or raw_event.element_name or "Unknown Control",
            automation_id=f"auto_{hash(raw_event.element_name or 'elem') % 10000}",
            bounding_box=raw_event.position + [40, 20] if raw_event.position else [0, 0, 100, 30]
        )

        context = sanitized_data.get("context", {})
        if sanitized_data.get("value"):
            context["entered_value"] = sanitized_data["value"]
        if getattr(raw_event, "is_simulated", False):
            context["is_simulated"] = True

        return SemanticEvent(
            event_id=event_id,
            timestamp=raw_event.timestamp,
            application=raw_event.application,
            window_title=raw_event.window_title,
            event_type=action_type,
            action=action_type,
            target=target,
            context=context,
            sensitivity=sanitized_data.get("sensitivity", "normal")
        )
