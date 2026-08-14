import logging
from typing import Dict, Any, Optional, Callable
from datetime import datetime

logger = logging.getLogger("agent.observer.input")

class RawUIEvent:
    def __init__(
        self,
        event_type: str, # CLICK, KEYPRESS, INPUT, SHORTCUT, FOCUS
        action: str,
        application: str,
        window_title: str,
        element_name: Optional[str] = None,
        element_type: Optional[str] = None,
        value: Optional[str] = None,
        position: Optional[list] = None,
        context: Optional[Dict[str, Any]] = None,
        is_simulated: bool = False
    ):
        self.timestamp = datetime.utcnow().isoformat()
        self.event_type = event_type
        self.action = action
        self.application = application
        self.window_title = window_title
        self.element_name = element_name
        self.element_type = element_type or "button"
        self.value = value
        self.position = position or [0, 0]
        self.context = context or {}
        self.is_simulated = is_simulated

class InputListener:
    """
    Event stream listener for desktop UI components.
    
    NOTE: Currently operating in simulation/test event dispatch mode.
    Low-level OS keyboard/mouse hook capture belongs to the dedicated native observer module.
    """
    def __init__(self, callback: Optional[Callable[[RawUIEvent], None]] = None):
        self.callback = callback
        self._is_listening = False


    def start(self):
        self._is_listening = True
        logger.info("Input listener started.")

    def stop(self):
        self._is_listening = False
        logger.info("Input listener stopped.")

    def emit_event(self, event: RawUIEvent):
        if self._is_listening and self.callback:
            self.callback(event)
