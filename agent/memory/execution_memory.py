import json
import logging
import uuid
from typing import Optional, List
from agent.memory.database import get_connection
from agent.memory.models import WorkflowExecution, ExecutionResult

logger = logging.getLogger("agent.memory.execution")

class ExecutionMemory:
    @staticmethod
    def record_execution(execution: WorkflowExecution) -> WorkflowExecution:
        conn = get_connection()
        cursor = conn.cursor()
        try:
            cursor.execute("""
            INSERT OR REPLACE INTO workflow_executions (
                id, workflow_id, status, started_at, completed_at,
                trigger_reason, risk_approved_by_user
            ) VALUES (?, ?, ?, ?, ?, ?, ?)
            """, (
                execution.id,
                execution.workflow_id,
                execution.status,
                execution.started_at,
                execution.completed_at,
                execution.trigger_reason,
                1 if execution.risk_approved_by_user else 0
            ))
            
            for res in execution.results:
                res_id = res.id or f"res_{uuid.uuid4().hex[:8]}"
                cursor.execute("""
                INSERT OR REPLACE INTO execution_results (
                    id, execution_id, step_id, status, error_message,
                    verification_passed, screenshot_path, timestamp
                ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
                """, (
                    res_id,
                    execution.id,
                    res.step_id,
                    res.status,
                    res.error_message,
                    1 if res.verification_passed else 0,
                    res.screenshot_path,
                    res.timestamp
                ))
            conn.commit()
            return execution
        finally:
            conn.close()

    @staticmethod
    def list_executions(limit: int = 50) -> List[WorkflowExecution]:
        conn = get_connection()
        cursor = conn.cursor()
        try:
            cursor.execute("SELECT * FROM workflow_executions ORDER BY started_at DESC LIMIT ?", (limit,))
            rows = cursor.fetchall()
            executions = []
            for r in rows:
                cursor.execute("SELECT * FROM execution_results WHERE execution_id = ? ORDER BY timestamp ASC", (r["id"],))
                res_rows = cursor.fetchall()
                results = [
                    ExecutionResult(
                        id=rr["id"],
                        execution_id=rr["execution_id"],
                        step_id=rr["step_id"],
                        status=rr["status"],
                        error_message=rr["error_message"],
                        verification_passed=bool(rr["verification_passed"]),
                        screenshot_path=rr["screenshot_path"],
                        timestamp=rr["timestamp"]
                    ) for rr in res_rows
                ]
                executions.append(WorkflowExecution(
                    id=r["id"],
                    workflow_id=r["workflow_id"],
                    status=r["status"],
                    started_at=r["started_at"],
                    completed_at=r["completed_at"],
                    trigger_reason=r["trigger_reason"],
                    risk_approved_by_user=bool(r["risk_approved_by_user"]),
                    results=results
                ))
            return executions
        finally:
            conn.close()
