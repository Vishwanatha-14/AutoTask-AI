"""
Global Agent Control State Module
"""

class AgentControlState:
    state: str = "idle"  # idle, observing, executing, paused, error
    emergency_stop: bool = False
    pause_learning: bool = False
    active_workflow_id: str | None = None
    events_captured: int = 0
    detected_workflows: int = 0
    approved_workflows: int = 0

control_state = AgentControlState()
