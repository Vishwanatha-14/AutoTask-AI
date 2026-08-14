import asyncio
import uuid
import logging
from datetime import datetime
from typing import Optional, List, Dict, Any
from agent.memory.models import Workflow, WorkflowStep, WorkflowExecution, ExecutionResult
from agent.memory.workflow_memory import WorkflowMemory
from agent.memory.execution_memory import ExecutionMemory
from agent.safety.guardrails import ExecutionGuardrails
from agent.safety.audit_logger import AuditLogger
from agent.executor.ui_driver import UIDriver
from agent.executor.verifier import StepVerifier
from agent.control_state import control_state
from agent.api.websocket import ws_manager

logger = logging.getLogger("agent.executor.runner")

class WorkflowRunner:
    """Orchestrates step-by-step workflow execution with safety guardrails and real-time telemetry."""
    
    @staticmethod
    async def run_workflow(workflow_id: str, trigger_reason: str = "Manual UI Request", risk_approved: bool = False) -> WorkflowExecution:
        workflow = WorkflowMemory.get_workflow(workflow_id)
        if not workflow:
            raise ValueError(f"Workflow '{workflow_id}' not found.")

        exec_id = f"exec_{uuid.uuid4().hex[:8]}"
        execution = WorkflowExecution(
            id=exec_id,
            workflow_id=workflow_id,
            status="running",
            started_at=datetime.utcnow().isoformat(),
            trigger_reason=trigger_reason,
            risk_approved_by_user=risk_approved,
            results=[]
        )

        # 1. Guardrail Safety Check
        is_allowed, guardrail_msg = ExecutionGuardrails.validate_workflow_execution(workflow, user_override=risk_approved)
        if not is_allowed:
            execution.status = "failed"
            execution.completed_at = datetime.utcnow().isoformat()
            ExecutionMemory.record_execution(execution)
            
            await ws_manager.broadcast("EXECUTION_FAILED", {
                "execution_id": exec_id,
                "workflow_id": workflow_id,
                "reason": guardrail_msg
            })
            return execution

        # 2. Lock State to Executing
        control_state.state = "executing"
        control_state.active_workflow_id = workflow_id
        
        await ws_manager.broadcast("EXECUTION_STARTED", {
            "execution_id": exec_id,
            "workflow_id": workflow_id,
            "workflow_name": workflow.name,
            "total_steps": len(workflow.steps)
        })

        AuditLogger.log_event("WORKFLOW_EXECUTION_STARTED", "WorkflowRunner", {
            "execution_id": exec_id,
            "workflow_id": workflow_id,
            "workflow_name": workflow.name,
            "steps": len(workflow.steps)
        }, severity="info")

        overall_status = "completed"

        # 3. Step Execution Loop
        for step in workflow.steps:
            # Check for Emergency Killswitch during execution
            if control_state.emergency_stop:
                logger.warning("Emergency Stop killswitch triggered during workflow execution %s!", exec_id)
                overall_status = "cancelled"
                break

            step_start = datetime.utcnow().isoformat()
            
            # Execute Action via UI Driver
            driver_result = UIDriver.execute_action(step.action_name, step.target_element, step.parameters)
            
            # Verify Post-Step State
            verified, verify_msg = StepVerifier.verify_step(
                step.expected_result,
                step.verification_type,
                driver_result
            )

            if driver_result.get("status") == "simulated":
                step_status = "simulated"
            elif driver_result.get("status") == "success" and verified:
                step_status = "success"
            else:
                step_status = "failed"

            if step_status == "failed":
                overall_status = "failed"

            res = ExecutionResult(
                id=f"res_{uuid.uuid4().hex[:8]}",
                execution_id=exec_id,
                step_id=step.id or f"step_{step.step_order}",
                status=step_status,
                error_message=None if verified else verify_msg,
                verification_passed=verified,
                screenshot_path=f"/screenshots/{exec_id}_step_{step.step_order}.png",
                timestamp=step_start
            )
            execution.results.append(res)

            # Broadcast Step Telemetry
            await ws_manager.broadcast("STEP_EXECUTED", {
                "execution_id": exec_id,
                "workflow_id": workflow_id,
                "step_order": step.step_order,
                "action_name": step.action_name,
                "target_element": step.target_element,
                "status": step_status,
                "verification_message": verify_msg
            })

            if step_status == "failed":
                logger.error("Workflow %s failed at step %d: %s", workflow_id, step.step_order, verify_msg)
                break

            await asyncio.sleep(0.5) # Smooth execution transition

        # 4. Finalize Execution
        execution.status = overall_status
        execution.completed_at = datetime.utcnow().isoformat()
        ExecutionMemory.record_execution(execution)

        # Release State Lock
        control_state.state = "idle"
        control_state.active_workflow_id = None

        status_event = "EXECUTION_COMPLETED" if overall_status == "completed" else "EXECUTION_FAILED"
        await ws_manager.broadcast(status_event, {
            "execution_id": exec_id,
            "workflow_id": workflow_id,
            "status": overall_status,
            "completed_steps": len(execution.results),
            "total_steps": len(workflow.steps)
        })

        AuditLogger.log_event(
            f"WORKFLOW_EXECUTION_{overall_status.upper()}",
            "WorkflowRunner",
            {"execution_id": exec_id, "workflow_id": workflow_id, "status": overall_status},
            severity="info" if overall_status == "completed" else "warning"
        )

        return execution
