import json
import logging
import uuid
from typing import Optional, List, Dict, Any
from agent.memory.database import get_connection
from agent.memory.models import Workflow, WorkflowStep

logger = logging.getLogger("agent.memory.workflow")

class WorkflowMemory:
    @staticmethod
    def save_workflow(workflow: Workflow) -> Workflow:
        conn = get_connection()
        cursor = conn.cursor()
        try:
            cursor.execute("""
            INSERT OR REPLACE INTO workflows (
                id, name, intent, frequency, success_rate, confidence_score,
                risk_level, approval_status, trigger_type, trigger_config_json,
                created_at, updated_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            """, (
                workflow.id,
                workflow.name,
                workflow.intent,
                workflow.frequency,
                workflow.success_rate,
                workflow.confidence_score,
                workflow.risk_level,
                workflow.approval_status,
                workflow.trigger_type,
                json.dumps(workflow.trigger_config),
                workflow.created_at,
                workflow.updated_at
            ))
            
            # Save steps
            cursor.execute("DELETE FROM workflow_steps WHERE workflow_id = ?", (workflow.id,))
            for step in workflow.steps:
                step_id = step.id or f"step_{uuid.uuid4().hex[:8]}"
                cursor.execute("""
                INSERT INTO workflow_steps (
                    id, workflow_id, step_order, action_name, target_element,
                    parameters_json, expected_result, verification_type, timeout_sec
                ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
                """, (
                    step_id,
                    workflow.id,
                    step.step_order,
                    step.action_name,
                    step.target_element,
                    json.dumps(step.parameters),
                    step.expected_result,
                    step.verification_type,
                    step.timeout_sec
                ))
            conn.commit()
            return workflow
        finally:
            conn.close()

    @staticmethod
    def get_workflow(workflow_id: str) -> Optional[Workflow]:
        conn = get_connection()
        cursor = conn.cursor()
        try:
            cursor.execute("SELECT * FROM workflows WHERE id = ?", (workflow_id,))
            row = cursor.fetchone()
            if not row:
                return None
            
            cursor.execute("SELECT * FROM workflow_steps WHERE workflow_id = ? ORDER BY step_order ASC", (workflow_id,))
            step_rows = cursor.fetchall()
            steps = [
                WorkflowStep(
                    id=sr["id"],
                    workflow_id=sr["workflow_id"],
                    step_order=sr["step_order"],
                    action_name=sr["action_name"],
                    target_element=sr["target_element"],
                    parameters=json.loads(sr["parameters_json"] or "{}"),
                    expected_result=sr["expected_result"],
                    verification_type=sr["verification_type"],
                    timeout_sec=sr["timeout_sec"]
                ) for sr in step_rows
            ]
            
            return Workflow(
                id=row["id"],
                name=row["name"],
                intent=row["intent"],
                frequency=row["frequency"],
                success_rate=row["success_rate"],
                confidence_score=row["confidence_score"],
                risk_level=row["risk_level"],
                approval_status=row["approval_status"],
                trigger_type=row["trigger_type"],
                trigger_config=json.loads(row["trigger_config_json"] or "{}"),
                steps=steps,
                created_at=row["created_at"],
                updated_at=row["updated_at"]
            )
        finally:
            conn.close()

    @staticmethod
    def list_workflows(status_filter: Optional[str] = None) -> List[Workflow]:
        conn = get_connection()
        cursor = conn.cursor()
        try:
            if status_filter:
                cursor.execute("SELECT id FROM workflows WHERE approval_status = ? ORDER BY confidence_score DESC", (status_filter,))
            else:
                cursor.execute("SELECT id FROM workflows ORDER BY confidence_score DESC")
            
            rows = cursor.fetchall()
            return [WorkflowMemory.get_workflow(r["id"]) for r in rows if r["id"]]
        finally:
            conn.close()

    @staticmethod
    def update_approval(workflow_id: str, status: str) -> bool:
        conn = get_connection()
        cursor = conn.cursor()
        try:
            cursor.execute(
                "UPDATE workflows SET approval_status = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?",
                (status, workflow_id)
            )
            conn.commit()
            return cursor.rowcount > 0
        finally:
            conn.close()
