import json
import logging
import uuid
from typing import Dict, Any, Optional
from agent.memory.database import get_connection

logger = logging.getLogger("agent.safety.audit_logger")

class AuditLogger:
    @staticmethod
    def log_event(event_type: str, actor: str, details: Dict[str, Any], severity: str = "info"):
        """Records a security or execution event into the SQLite audit_logs table."""
        conn = get_connection()
        cursor = conn.cursor()
        try:
            log_id = f"audit_{uuid.uuid4().hex[:8]}"
            cursor.execute("""
            INSERT INTO audit_logs (id, timestamp, event_type, actor, details_json, severity)
            VALUES (?, CURRENT_TIMESTAMP, ?, ?, ?, ?)
            """, (
                log_id,
                event_type,
                actor,
                json.dumps(details),
                severity
            ))
            conn.commit()
            logger.info("Audit Log [%s] %s by %s: %s", severity.upper(), event_type, actor, details)
        except Exception as e:
            logger.error("Failed to record audit log: %s", e)
        finally:
            conn.close()
