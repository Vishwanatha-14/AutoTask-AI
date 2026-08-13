import logging
import uvicorn
from agent.config import settings
from agent.memory.database import init_db

logging.basicConfig(
    level=logging.INFO,
    format="%(asctime)s [%(levelname)s] %(name)s: %(message)s"
)
logger = logging.getLogger("agent.main")

def main():
    logger.info("=" * 60)
    logger.info("Starting %s v%s...", settings.app_name, settings.version)
    logger.info("Initializing SQLite Local Store at: %s", settings.db_path)
    init_db()
    
    logger.info("Starting Local Agent Server on http://%s:%d", settings.api_host, settings.api_port)
    uvicorn.run(
        "agent.api.server:app",
        host=settings.api_host,
        port=settings.api_port,
        reload=False,
        log_level="info"
    )

if __name__ == "__main__":
    main()
