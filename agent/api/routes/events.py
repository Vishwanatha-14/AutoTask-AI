from typing import List
from fastapi import APIRouter
from agent.memory.models import SemanticEvent
from agent.memory.database import get_connection

router = APIRouter(prefix="/api/agent", tags=["Events"])

@router.get("/events", response_model=List[SemanticEvent])
async def list_recent_events(limit: int = 50):
    conn = get_connection()
    cursor = conn.cursor()
    try:
        cursor.execute("SELECT * FROM semantic_events ORDER BY timestamp DESC LIMIT ?", (limit,))
        rows = cursor.fetchall()
        events = []
        for r in rows:
            events.append(SemanticEvent(
                event_id=r["event_id"],
                timestamp=r["timestamp"],
                application=r["application"],
                window_title=r["window_title"],
                event_type=r["action_type"],
                action=r["action_type"],
                sensitivity=r["sensitivity"]
            ))
        return events
    finally:
        conn.close()
