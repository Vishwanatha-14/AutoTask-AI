from fastapi import APIRouter, HTTPException
from agent.memory.models import AgentStatus
from agent.config import settings
from agent.api.websocket import ws_manager
from agent.control_state import control_state
from agent.observer.observer_manager import observer_manager

router = APIRouter(prefix="/api/agent", tags=["Agent Control"])

@router.get("/status", response_model=AgentStatus)
async def get_agent_status():
    return AgentStatus(
        state=control_state.state,
        emergency_stop=control_state.emergency_stop,
        pause_learning=control_state.pause_learning,
        active_workflow_id=control_state.active_workflow_id,
        events_captured_count=control_state.events_captured,
        detected_workflows_count=control_state.detected_workflows,
        approved_workflows_count=control_state.approved_workflows
    )

@router.post("/start")
async def start_agent():
    if control_state.emergency_stop:
        raise HTTPException(status_code=400, detail="Cannot start agent while Emergency Stop is engaged. Reset emergency stop first.")
    control_state.state = "observing"
    control_state.pause_learning = False
    observer_manager.start()
    await ws_manager.broadcast("AGENT_STATUS_CHANGED", {"state": control_state.state, "emergency_stop": False})
    return {"status": "ok", "message": "Agent observation started.", "state": control_state.state}

@router.post("/pause")
async def pause_agent():
    control_state.state = "paused"
    control_state.pause_learning = True
    observer_manager.stop()
    await ws_manager.broadcast("AGENT_STATUS_CHANGED", {"state": control_state.state, "pause_learning": True})
    return {"status": "ok", "message": "Agent paused.", "state": control_state.state}

@router.post("/stop")
async def emergency_stop():
    """EMERGENCY KILLSWITCH: Instantly halts all active executions and locks agent."""
    control_state.state = "idle"
    control_state.emergency_stop = True
    control_state.active_workflow_id = None
    observer_manager.stop()
    await ws_manager.broadcast("EMERGENCY_STOP_TRIGGERED", {"state": "idle", "emergency_stop": True})
    return {"status": "ok", "message": "EMERGENCY STOP ENGAGED. All execution and observation terminated immediately.", "state": "idle"}

@router.post("/reset-emergency-stop")
async def reset_emergency_stop():
    control_state.emergency_stop = False
    control_state.state = "idle"
    observer_manager.stop()
    await ws_manager.broadcast("AGENT_STATUS_CHANGED", {"state": "idle", "emergency_stop": False})
    return {"status": "ok", "message": "Emergency stop disengaged. Agent returned to idle state."}

@router.get("/audit-logs")
async def get_audit_logs():
    """Fetches security audit trail logs from SQLite database."""
    from agent.memory.database import get_connection
    conn = get_connection()
    cursor = conn.cursor()
    try:
        cursor.execute("SELECT * FROM audit_logs ORDER BY timestamp DESC LIMIT 100")
        rows = cursor.fetchall()
        logs = []
        for r in rows:
            logs.append({
                "id": r["id"],
                "timestamp": r["timestamp"],
                "event_type": r["event_type"],
                "actor": r["actor"],
                "details": r["details_json"],
                "severity": r["severity"]
            })
        return logs
    finally:
        conn.close()

@router.get("/semantic-events")
async def get_semantic_events():
    """Fetches recent recorded semantic events from SQLite database."""
    from agent.memory.database import get_connection
    import json
    conn = get_connection()
    cursor = conn.cursor()
    try:
        cursor.execute("SELECT * FROM semantic_events ORDER BY timestamp DESC LIMIT 100")
        rows = cursor.fetchall()
        events = []
        for r in rows:
            events.append({
                "id": r["id"],
                "event_id": r["event_id"],
                "timestamp": r["timestamp"],
                "application": r["application"],
                "window_title": r["window_title"],
                "action_type": r["action_type"],
                "element_name": r["element_name"],
                "element_type": r["element_type"],
                "context": json.loads(r["context_json"] or "{}"),
                "sensitivity": r["sensitivity"]
            })
        return events
    finally:
        conn.close()

@router.get("/privacy-settings")
async def get_privacy_settings():
    """Returns current privacy blocklist configuration."""
    return {
        "ignored_apps": settings.ignored_apps,
        "redact_sensitive_inputs": True,
        "threshold_suggest": settings.threshold_suggest,
        "threshold_auto_execute": settings.threshold_auto_execute
    }

