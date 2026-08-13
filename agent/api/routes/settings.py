from typing import Dict, Any
from fastapi import APIRouter
from agent.memory.preference_memory import PreferenceMemory
from agent.config import settings

router = APIRouter(prefix="/api/agent", tags=["Settings"])

@router.get("/settings")
async def get_settings():
    stored = PreferenceMemory.get_all_preferences()
    return {
        "app_name": settings.app_name,
        "version": settings.version,
        "threshold_suggest": settings.threshold_suggest,
        "threshold_approval_needed": settings.threshold_approval_needed,
        "threshold_auto_execute": settings.threshold_auto_execute,
        "pause_learning": settings.pause_learning,
        "emergency_stop": settings.emergency_stop,
        "ignored_apps": stored.get("ignored_apps", settings.ignored_apps),
        "custom_preferences": stored
    }

@router.put("/settings")
async def update_settings(payload: Dict[str, Any]):
    for key, value in payload.items():
        PreferenceMemory.set_preference(key, value)
    return {"status": "ok", "message": "Settings updated successfully."}
