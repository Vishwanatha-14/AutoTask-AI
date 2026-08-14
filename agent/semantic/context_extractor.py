import re
import logging
from typing import Dict, Any, Optional
from agent.memory.models import SemanticEvent

logger = logging.getLogger("agent.semantic.context")

# Extraction Regexes
FILE_EXT_PATTERN = re.compile(r"([a-zA-Z0-9_-]+\.(xlsx|csv|pdf|docx|txt|json|py|html))", re.IGNORECASE)
DOMAIN_PATTERN = re.compile(r"https?://(?:www\.)?([a-zA-Z0-9.-]+\.[a-zA-Z]{2,})", re.IGNORECASE)

class ContextExtractor:
    @staticmethod
    def enrich_context(event: SemanticEvent) -> SemanticEvent:
        """Enriches event context with inferred application file names, URLs, and UI domains."""
        title = event.window_title or ""
        app = event.application.lower()
        
        # 1. Detect Active File/Document Name from Window Title
        file_match = FILE_EXT_PATTERN.search(title)
        if file_match:
            event.context["active_document"] = file_match.group(1)
            event.context["file_type"] = file_match.group(2).lower()

        # 2. Detect Web Domain if browser
        if "chrome" in app or "edge" in app or "firefox" in app or "browser" in app:
            domain_match = DOMAIN_PATTERN.search(title)
            if domain_match:
                event.context["web_domain"] = domain_match.group(1)
            else:
                # Infer domain from title parts
                if " - " in title:
                    event.context["page_heading"] = title.split(" - ")[0]

        # 3. Application Category Classification
        if any(x in app for x in ["excel", "calc", "sheets"]):
            event.context["app_category"] = "spreadsheet"
        elif any(x in app for x in ["chrome", "edge", "firefox"]):
            event.context["app_category"] = "browser"
        elif any(x in app for x in ["outlook", "thunderbird", "mail"]):
            event.context["app_category"] = "email_client"
        elif any(x in app for x in ["code", "devenv", "pycharm", "cursor"]):
            event.context["app_category"] = "developer_ide"
        else:
            event.context["app_category"] = "general_desktop"

        return event
