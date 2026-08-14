"""
Centralized Action Registry for Phase 6 Execution Engine.
Defines, validates, and authorizes all desktop execution actions against strict allowlists.
"""
import re
import logging
from typing import Dict, List, Any, Optional, Tuple, Callable
from dataclasses import dataclass, field

logger = logging.getLogger("agent.execution.action_registry")


class ExecutionEngineError(Exception):
    """Base exception for execution engine errors."""
    pass


class UnsupportedActionError(ExecutionEngineError):
    """Raised when an action is not registered in the action registry."""
    pass


class InvalidParameterError(ExecutionEngineError):
    """Raised when required parameters for an action are missing or invalid."""
    pass


class SecurityViolationError(ExecutionEngineError):
    """Raised when an action or parameter violates safety boundaries."""
    pass


# Forbidden patterns to prevent shell/code injection attempts
DANGEROUS_PATTERNS = [
    re.compile(r"(\b(eval|exec|import|__import__|os\.system|subprocess|Popen|shell_exec|system|passthru)\b)", re.IGNORECASE),
    re.compile(r"(\b(powershell|cmd\.exe|/bin/sh|/bin/bash|bash|sh|zsh)\b)", re.IGNORECASE),
    re.compile(r"([;&|`$><]\s*(rm|del|format|shutdown|curl|wget|nc|netcat|invoke-expression|iex)\b)", re.IGNORECASE),
]


@dataclass
class ActionDefinition:
    """Specification of an authorized executable action."""
    name: str
    description: str
    handler_method: str
    required_params: List[str] = field(default_factory=list)
    optional_params: List[str] = field(default_factory=list)
    requires_target: bool = False
    aliases: List[str] = field(default_factory=list)
    is_safe_read_only: bool = False


class ActionRegistry:
    """Central registry mapping authorized action names to executor methods with parameter schemas."""

    def __init__(self):
        self._actions: Dict[str, ActionDefinition] = {}
        self._alias_map: Dict[str, str] = {}
        self._register_default_actions()

    def _register_default_actions(self):
        """Initializes standard Phase 5 approved action definitions."""
        default_defs = [
            ActionDefinition(
                name="open_application",
                description="Launch or focus a desktop application by executable name or path",
                handler_method="open_application",
                required_params=[],  # Can accept target_element or 'application' parameter
                optional_params=["application", "args", "working_dir"],
                requires_target=False,
                aliases=["launch_app", "open_app", "open", "launch"]
            ),
            ActionDefinition(
                name="close_application",
                description="Close a running application or window",
                handler_method="close_application",
                required_params=[],
                optional_params=["application", "window_title", "force"],
                requires_target=False,
                aliases=["close_app", "close"]
            ),
            ActionDefinition(
                name="click_element",
                description="Click a UI element or button",
                handler_method="click_element",
                required_params=[],
                optional_params=["x", "y", "button", "clicks", "element_name"],
                requires_target=False,  # Can use target_element or coordinates
                aliases=["click_button", "click", "choose", "tap"]
            ),
            ActionDefinition(
                name="double_click",
                description="Double click a UI element or file",
                handler_method="double_click",
                required_params=[],
                optional_params=["x", "y", "element_name"],
                requires_target=False,
                aliases=["double_click_element", "double_tap"]
            ),
            ActionDefinition(
                name="right_click",
                description="Context menu right click on a UI element",
                handler_method="right_click",
                required_params=[],
                optional_params=["x", "y", "element_name"],
                requires_target=False,
                aliases=["context_click", "right_click_element"]
            ),
            ActionDefinition(
                name="type_text",
                description="Input text into an active control or text field",
                handler_method="type_text",
                required_params=[],  # Can provide 'value', 'text', 'entered_value'
                optional_params=["value", "text", "entered_value", "clear_first", "press_enter"],
                requires_target=False,
                aliases=["input_text", "type", "input", "enter_text"]
            ),
            ActionDefinition(
                name="clear_text",
                description="Clear existing text in an editable input element",
                handler_method="clear_text",
                required_params=[],
                optional_params=["element_name"],
                requires_target=False,
                aliases=["clear_input", "clear"]
            ),
            ActionDefinition(
                name="press_key",
                description="Send a single keyboard key press event",
                handler_method="press_key",
                required_params=[],  # key or keys in params or target_element
                optional_params=["key", "keys", "count"],
                requires_target=False,
                aliases=["send_key", "keypress"]
            ),
            ActionDefinition(
                name="hotkey",
                description="Send a keyboard shortcut key combination (e.g. ctrl+s)",
                handler_method="hotkey",
                required_params=[],  # keys or hotkey in params or target_element
                optional_params=["keys", "hotkey", "combo"],
                requires_target=False,
                aliases=["shortcut", "key_combination", "press_hotkey"]
            ),
            ActionDefinition(
                name="save_file",
                description="Trigger save file operation or file save dialog",
                handler_method="save_file",
                required_params=[],
                optional_params=["filepath", "filename", "path", "overwrite"],
                requires_target=False,
                aliases=["save", "save_document", "export_file"]
            ),
            ActionDefinition(
                name="copy_data",
                description="Copy selected content to system clipboard",
                handler_method="copy_data",
                required_params=[],
                optional_params=["target_element"],
                requires_target=False,
                aliases=["copy", "copy_selection"]
            ),
            ActionDefinition(
                name="paste_data",
                description="Paste clipboard content into active target",
                handler_method="paste_data",
                required_params=[],
                optional_params=["target_element", "value"],
                requires_target=False,
                aliases=["paste", "paste_clipboard"]
            ),
            ActionDefinition(
                name="select_option",
                description="Select an option from a dropdown, listbox, or combo menu",
                handler_method="select_option",
                required_params=[],
                optional_params=["option", "value", "index", "element_name"],
                requires_target=False,
                aliases=["select_menu", "select", "choose_option"]
            ),
            ActionDefinition(
                name="interact_element",
                description="General UI element interaction",
                handler_method="interact_element",
                required_params=[],
                optional_params=["action_detail", "interaction_type"],
                requires_target=False,
                aliases=["interact", "ui_interact"]
            ),
            ActionDefinition(
                name="wait_condition",
                description="Pause execution for a brief duration or until UI element appears",
                handler_method="wait_condition",
                required_params=[],
                optional_params=["duration_sec", "seconds", "condition", "timeout"],
                requires_target=False,
                aliases=["wait", "sleep", "delay"]
            ),
            ActionDefinition(
                name="switch_window",
                description="Bring a target application window to front and set focus",
                handler_method="switch_window",
                required_params=[],
                optional_params=["window_title", "title", "process_name"],
                requires_target=False,
                aliases=["focus_window", "switch", "activate_window"]
            ),
            ActionDefinition(
                name="scroll",
                description="Scroll active viewport or target UI element",
                handler_method="scroll",
                required_params=[],
                optional_params=["direction", "amount", "clicks"],
                requires_target=False,
                aliases=["scroll_down", "scroll_up", "mouse_scroll"]
            )
        ]

        for defn in default_defs:
            self.register(defn)

    def register(self, definition: ActionDefinition) -> None:
        """Registers a new action definition and its aliases."""
        canon_name = definition.name.lower().strip()
        self._actions[canon_name] = definition
        self._alias_map[canon_name] = canon_name
        for alias in definition.aliases:
            self._alias_map[alias.lower().strip()] = canon_name

    def resolve_action_name(self, raw_action: str) -> Optional[str]:
        """Resolves an action name or alias to canonical registered name."""
        if not raw_action or not isinstance(raw_action, str):
            return None
        norm = raw_action.lower().strip().replace(" ", "_").replace("-", "_")
        return self._alias_map.get(norm)

    def is_action_supported(self, raw_action: str) -> bool:
        """Returns True if the action is recognized in registry."""
        return self.resolve_action_name(raw_action) is not None

    def get_action_definition(self, raw_action: str) -> Optional[ActionDefinition]:
        """Gets ActionDefinition for given action name or alias."""
        canon = self.resolve_action_name(raw_action)
        if not canon:
            return None
        return self._actions.get(canon)

    def get_all_registered_actions(self) -> List[str]:
        """Returns list of all canonical action names."""
        return sorted(list(self._actions.keys()))

    def check_security(self, action_name: str, target_element: Optional[str], parameters: Dict[str, Any]) -> None:
        """
        Enforces strict safety boundaries.
        Rejects shell execution, arbitrary python execution, code injection attempts recursively.
        """
        # 1. Action name check
        if not isinstance(action_name, str):
            raise SecurityViolationError("Action name must be a string.")

        for pat in DANGEROUS_PATTERNS:
            if pat.search(action_name):
                raise SecurityViolationError(f"Security violation in action name '{action_name}': Code/shell injection prohibited.")

        # 2. Target element check
        if target_element and isinstance(target_element, str):
            for pat in DANGEROUS_PATTERNS:
                if pat.search(target_element):
                    raise SecurityViolationError(f"Security violation in target_element '{target_element}': Code/shell injection prohibited.")

        # 3. Recursive parameters check
        def _inspect_recursively(obj: Any, path: str = "parameters") -> None:
            if isinstance(obj, str):
                for pat in DANGEROUS_PATTERNS:
                    if pat.search(obj):
                        raise SecurityViolationError(f"Security violation in {path}: Code/shell execution prohibited.")
            elif isinstance(obj, dict):
                for k, v in obj.items():
                    if isinstance(k, str):
                        for pat in DANGEROUS_PATTERNS:
                            if pat.search(k):
                                raise SecurityViolationError(f"Security violation in parameter key '{k}' at {path}: Code/shell execution prohibited.")
                    _inspect_recursively(v, f"{path}.{k}")
            elif isinstance(obj, (list, tuple, set)):
                for idx, item in enumerate(obj):
                    _inspect_recursively(item, f"{path}[{idx}]")

        if parameters is not None:
            _inspect_recursively(parameters, "parameters")

    def validate_action(
        self,
        raw_action: str,
        target_element: Optional[str] = None,
        parameters: Optional[Dict[str, Any]] = None
    ) -> Tuple[str, ActionDefinition]:
        """
        Validates an action against the registry.
        Returns canonical name and ActionDefinition or raises appropriate ExecutionEngineError.
        """
        if parameters is None:
            parameters = {}

        # Run security check first
        self.check_security(raw_action, target_element, parameters)

        canon = self.resolve_action_name(raw_action)
        if not canon:
            raise UnsupportedActionError(
                f"Action '{raw_action}' is not registered in the execution Action Registry. "
                f"Supported actions: {', '.join(self.get_all_registered_actions())}"
            )

        action_def = self._actions[canon]

        # Specific action-level parameter validations
        if canon == "open_application":
            app = parameters.get("application") or target_element
            if not app or not str(app).strip():
                raise InvalidParameterError("Action 'open_application' requires a valid 'application' parameter or target_element.")

        elif canon == "type_text":
            # Must have text or value in parameters or target
            val = parameters.get("value") or parameters.get("text") or parameters.get("entered_value")
            if val is None:
                # If neither provided in parameters, check if target has value
                if not target_element:
                    raise InvalidParameterError("Action 'type_text' requires 'value' or 'text' in parameters.")

        elif canon in ("press_key", "hotkey"):
            key_val = parameters.get("key") or parameters.get("keys") or parameters.get("hotkey") or parameters.get("combo") or target_element
            if not key_val:
                raise InvalidParameterError(f"Action '{canon}' requires a key specification ('key', 'keys', or 'hotkey').")

        return canon, action_def


# Singleton instance
action_registry = ActionRegistry()
