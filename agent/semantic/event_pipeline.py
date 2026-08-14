import json
import logging
import sqlite3
from typing import Optional, Dict, Any
from agent.memory.database import get_connection
from agent.memory.models import SemanticEvent
from agent.observer.input_listener import RawUIEvent
from agent.observer.privacy_filter import PrivacyFilter
from agent.semantic.event_normalizer import EventNormalizer
from agent.semantic.context_extractor import ContextExtractor
from agent.api.websocket import ws_manager

logger = logging.getLogger("agent.semantic.pipeline")

class EventPipeline:
    @staticmethod
    async def process_raw_event(raw_event: RawUIEvent) -> Optional[SemanticEvent]:
        """Runs a raw event through privacy filtering, normalization, context enrichment, and storage."""
        # 1. Privacy Filter
        sanitized = PrivacyFilter.sanitize_event_payload(
            app_name=raw_event.application,
            element_name=raw_event.element_name,
            value=raw_event.value,
            context=raw_event.context
        )
        
        if sanitized.get("ignored"):
            logger.info("Event ignored by privacy filter: %s", sanitized.get("reason"))
            return None

        # 2. Semantic Normalization
        event = EventNormalizer.normalize(raw_event, sanitized)

        # 3. Context Enrichment
        event = ContextExtractor.enrich_context(event)

        # 4. Storage to SQLite Database
        EventPipeline._store_event(raw_event, event, sanitized)

        # 5. Live WebSocket Broadcast
        event_dict = event.model_dump() if hasattr(event, "model_dump") else event.dict()
        await ws_manager.broadcast("NEW_SEMANTIC_EVENT", event_dict)

        return event

    @staticmethod
    def _store_event(raw_event: RawUIEvent, event: SemanticEvent, sanitized: Dict[str, Any]):
        conn = get_connection()
        cursor = conn.cursor()
        try:
            # Save Raw Event
            cursor.execute("""
            INSERT INTO events (id, timestamp, app_id, raw_type, payload_json, is_redacted)
            VALUES (?, ?, ?, ?, ?, ?)
            """, (
                event.event_id,
                event.timestamp,
                raw_event.application,
                raw_event.action,
                json.dumps({
                    "element_name": sanitized.get("element_name"),
                    "position": raw_event.position,
                    "window_title": raw_event.window_title
                }),
                1 if event.sensitivity != "normal" else 0
            ))

            # Save Semantic Event
            target_name = event.target.name if event.target else None
            target_type = event.target.type if event.target else None
            
            cursor.execute("""
            INSERT INTO semantic_events (
                id, event_id, timestamp, application, window_title,
                action_type, element_name, element_type, context_json, sensitivity
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            """, (
                f"sem_{event.event_id}",
                event.event_id,
                event.timestamp,
                event.application,
                event.window_title,
                event.action,
                target_name,
                target_type,
                json.dumps(event.context),
                event.sensitivity
            ))

            conn.commit()
        except Exception as e:
            logger.error("Error storing semantic event: %s", e)
        finally:
            conn.close()
