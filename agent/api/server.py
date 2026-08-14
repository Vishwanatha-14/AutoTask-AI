import logging
from fastapi import FastAPI, WebSocket, WebSocketDisconnect
from fastapi.middleware.cors import CORSMiddleware
from agent.config import settings
from agent.memory.database import init_db
from agent.api.websocket import ws_manager
from agent.api.routes import agent, workflows, events, settings as settings_route

logger = logging.getLogger("agent.api.server")

def create_app() -> FastAPI:
    app = FastAPI(
        title=settings.app_name,
        version=settings.version,
        description="Local-first Windows AI Desktop Automation Agent Backend API"
    )

    # Allow CORS for local React application
    app.add_middleware(
        CORSMiddleware,
        allow_origins=["*"],
        allow_credentials=True,
        allow_methods=["*"],
        allow_headers=["*"],
    )

    # Initialize Database on Startup
    @app.on_event("startup")
    async def startup_event():
        logger.info("Initializing Agent Local Database...")
        init_db()

    # Include REST Routes
    app.include_router(agent.router)
    app.include_router(workflows.router)
    app.include_router(events.router)
    app.include_router(settings_route.router)

    # Telemetry WebSocket Endpoint
    @app.websocket("/ws/agent")
    async def websocket_endpoint(websocket: WebSocket):
        await ws_manager.connect(websocket)
        try:
            while True:
                data = await websocket.receive_text()
                # Handle incoming control commands if any
                logger.debug("Received WebSocket message: %s", data)
        except WebSocketDisconnect:
            ws_manager.disconnect(websocket)

    @app.get("/health")
    async def health_check():
        return {"status": "ok", "app": settings.app_name, "version": settings.version}

    return app

app = create_app()
