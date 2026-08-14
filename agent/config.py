import os
from pathlib import Path
from pydantic import BaseModel

BASE_DIR = Path(__file__).resolve().parent.parent
DATA_DIR = BASE_DIR / "data"
DATA_DIR.mkdir(exist_ok=True)

DB_PATH = os.getenv("AGENT_DB_PATH", str(DATA_DIR / "autotask.db"))
API_HOST = os.getenv("AGENT_HOST", "127.0.0.1")
API_PORT = int(os.getenv("AGENT_PORT", "8000"))
GEMINI_API_KEY = os.getenv("GEMINI_API_KEY", "")

class Settings(BaseModel):
    app_name: str = "AutoTask AI Agent"
    version: str = "1.0.0"
    db_path: str = DB_PATH
    api_host: str = API_HOST
    api_port: int = API_PORT
    
    # Confidence Thresholds
    threshold_suggest: float = 0.50
    threshold_approval_needed: float = 0.80
    threshold_auto_execute: float = 0.95
    
    # Privacy & Security
    pause_learning: bool = False
    emergency_stop: bool = False
    ignored_apps: list[str] = [
        "KeePass.exe", "1Password.exe", "Bitwarden.exe", "CredentialManager"
    ]
    
settings = Settings()
