import sqlite3
import json
import logging
from typing import Optional, List, Dict, Any
from pathlib import Path
from agent.config import settings

logger = logging.getLogger("agent.memory.database")

def get_connection() -> sqlite3.Connection:
    conn = sqlite3.connect(settings.db_path, timeout=30.0, check_same_thread=False)
    conn.execute("PRAGMA journal_mode=WAL;")
    conn.execute("PRAGMA busy_timeout=30000;")
    conn.row_factory = sqlite3.Row
    return conn

def init_db():
    """Initialize SQLite tables and indexes."""
    db_file = Path(settings.db_path)
    db_file.parent.mkdir(parents=True, exist_ok=True)
    
    conn = get_connection()
    cursor = conn.cursor()
    
    # Applications table
    cursor.execute("""
    CREATE TABLE IF NOT EXISTS applications (
        id TEXT PRIMARY KEY,
        exe_path TEXT NOT NULL,
        title TEXT NOT NULL,
        category TEXT,
        is_ignored INTEGER DEFAULT 0,
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
    );
    """)
    
    # Raw events table
    cursor.execute("""
    CREATE TABLE IF NOT EXISTS events (
        id TEXT PRIMARY KEY,
        timestamp TIMESTAMP NOT NULL,
        app_id TEXT,
        raw_type TEXT NOT NULL,
        payload_json TEXT NOT NULL,
        is_redacted INTEGER DEFAULT 0,
        FOREIGN KEY(app_id) REFERENCES applications(id)
    );
    """)
    
    # Semantic events table
    cursor.execute("""
    CREATE TABLE IF NOT EXISTS semantic_events (
        id TEXT PRIMARY KEY,
        event_id TEXT UNIQUE,
        timestamp TIMESTAMP NOT NULL,
        application TEXT NOT NULL,
        window_title TEXT,
        action_type TEXT NOT NULL,
        element_name TEXT,
        element_type TEXT,
        context_json TEXT,
        sensitivity TEXT DEFAULT 'normal'
    );
    """)
    
    # Workflows table
    cursor.execute("""
    CREATE TABLE IF NOT EXISTS workflows (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        intent TEXT NOT NULL,
        frequency INTEGER DEFAULT 1,
        success_rate REAL DEFAULT 1.0,
        confidence_score REAL DEFAULT 0.0,
        risk_level TEXT CHECK(risk_level IN ('low', 'medium', 'high')) DEFAULT 'low',
        approval_status TEXT CHECK(approval_status IN ('pending', 'approved', 'rejected', 'ignored')) DEFAULT 'pending',
        trigger_type TEXT,
        trigger_config_json TEXT,
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
    );
    """)
    
    # Workflow steps table
    cursor.execute("""
    CREATE TABLE IF NOT EXISTS workflow_steps (
        id TEXT PRIMARY KEY,
        workflow_id TEXT NOT NULL,
        step_order INTEGER NOT NULL,
        action_name TEXT NOT NULL,
        target_element TEXT,
        parameters_json TEXT,
        expected_result TEXT,
        verification_type TEXT,
        timeout_sec INTEGER DEFAULT 10,
        FOREIGN KEY(workflow_id) REFERENCES workflows(id) ON DELETE CASCADE
    );
    """)
    
    # Workflow triggers table
    cursor.execute("""
    CREATE TABLE IF NOT EXISTS workflow_triggers (
        id TEXT PRIMARY KEY,
        workflow_id TEXT NOT NULL,
        trigger_kind TEXT NOT NULL,
        conditions_json TEXT NOT NULL,
        is_active INTEGER DEFAULT 1,
        FOREIGN KEY(workflow_id) REFERENCES workflows(id) ON DELETE CASCADE
    );
    """)
    
    # Workflow executions table
    cursor.execute("""
    CREATE TABLE IF NOT EXISTS workflow_executions (
        id TEXT PRIMARY KEY,
        workflow_id TEXT NOT NULL,
        status TEXT CHECK(status IN ('running', 'completed', 'failed', 'cancelled')) NOT NULL,
        started_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        completed_at TIMESTAMP,
        trigger_reason TEXT,
        risk_approved_by_user INTEGER DEFAULT 0,
        FOREIGN KEY(workflow_id) REFERENCES workflows(id)
    );
    """)
    
    # Execution results table
    cursor.execute("""
    CREATE TABLE IF NOT EXISTS execution_results (
        id TEXT PRIMARY KEY,
        execution_id TEXT NOT NULL,
        step_id TEXT NOT NULL,
        status TEXT CHECK(status IN ('success', 'failed', 'retried', 'skipped', 'simulated')) NOT NULL,
        error_message TEXT,
        verification_passed INTEGER DEFAULT 0,
        screenshot_path TEXT,
        timestamp TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        FOREIGN KEY(execution_id) REFERENCES workflow_executions(id) ON DELETE CASCADE
    );
    """)

    
    # User preferences table
    cursor.execute("""
    CREATE TABLE IF NOT EXISTS user_preferences (
        key TEXT PRIMARY KEY,
        value_json TEXT NOT NULL,
        updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
    );
    """)
    
    # Audit logs table
    cursor.execute("""
    CREATE TABLE IF NOT EXISTS audit_logs (
        id TEXT PRIMARY KEY,
        timestamp TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        event_type TEXT NOT NULL,
        actor TEXT NOT NULL,
        details_json TEXT NOT NULL,
        severity TEXT CHECK(severity IN ('info', 'warning', 'critical')) DEFAULT 'info'
    );
    """)
    
    # Indexes
    cursor.execute("CREATE INDEX IF NOT EXISTS idx_events_timestamp ON events(timestamp);")
    cursor.execute("CREATE INDEX IF NOT EXISTS idx_semantic_app ON semantic_events(application);")
    cursor.execute("CREATE INDEX IF NOT EXISTS idx_workflows_confidence ON workflows(confidence_score);")
    
    conn.commit()
    conn.close()
    logger.info("SQLite database initialized at %s", settings.db_path)
