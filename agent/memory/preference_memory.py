import json
import logging
from typing import Any, Optional, Dict
from agent.memory.database import get_connection

logger = logging.getLogger("agent.memory.preference")

class PreferenceMemory:
    @staticmethod
    def get_preference(key: str, default: Optional[Any] = None) -> Any:
        conn = get_connection()
        cursor = conn.cursor()
        try:
            cursor.execute("SELECT value_json FROM user_preferences WHERE key = ?", (key,))
            row = cursor.fetchone()
            if not row:
                return default
            return json.loads(row["value_json"])
        except Exception as e:
            logger.error("Error loading preference %s: %s", key, e)
            return default
        finally:
            conn.close()

    @staticmethod
    def set_preference(key: str, value: Any) -> bool:
        conn = get_connection()
        cursor = conn.cursor()
        try:
            cursor.execute("""
            INSERT OR REPLACE INTO user_preferences (key, value_json, updated_at)
            VALUES (?, ?, CURRENT_TIMESTAMP)
            """, (key, json.dumps(value)))
            conn.commit()
            return True
        except Exception as e:
            logger.error("Error setting preference %s: %s", key, e)
            return False
        finally:
            conn.close()

    @staticmethod
    def get_all_preferences() -> Dict[str, Any]:
        conn = get_connection()
        cursor = conn.cursor()
        try:
            cursor.execute("SELECT key, value_json FROM user_preferences")
            rows = cursor.fetchall()
            return {r["key"]: json.loads(r["value_json"]) for r in rows}
        finally:
            conn.close()
