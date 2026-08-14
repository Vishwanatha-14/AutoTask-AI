import uuid
from typing import Optional, List, Dict, Any
from fastapi import APIRouter, HTTPException
from agent.memory.models import Workflow, WorkflowExecution
from agent.memory.workflow_memory import WorkflowMemory
from agent.memory.execution_memory import ExecutionMemory
from agent.control_state import control_state
from agent.api.websocket import ws_manager
from agent.pattern.mining_service import PatternMiningService
from agent.executor.runner import WorkflowRunner

router = APIRouter(prefix="/api/agent", tags=["Workflows"])

@router.post("/mine-workflows", response_model=List[Workflow])
async def mine_workflows():
    """Triggers task mining analysis on recorded semantic events to discover workflow patterns."""
    discovered = await PatternMiningService.run_mining_cycle()
    return discovered

@router.get("/workflows", response_model=List[Workflow])
async def list_workflows(status: Optional[str] = None):
    return WorkflowMemory.list_workflows(status_filter=status)

@router.get("/workflows/{workflow_id}", response_model=Workflow)
async def get_workflow(workflow_id: str):
    wf = WorkflowMemory.get_workflow(workflow_id)
    if not wf:
        raise HTTPException(status_code=404, detail=f"Workflow {workflow_id} not found")
    return wf

@router.post("/workflows/{workflow_id}/approve")
async def approve_workflow(workflow_id: str):
    wf = WorkflowMemory.get_workflow(workflow_id)
    if not wf:
        raise HTTPException(status_code=404, detail=f"Workflow {workflow_id} not found")
    
    updated = WorkflowMemory.update_approval(workflow_id, "approved")
    if not updated:
        raise HTTPException(status_code=500, detail="Failed to update approval status")
    
    control_state.approved_workflows += 1
    await ws_manager.broadcast("WORKFLOW_APPROVED", {"workflow_id": workflow_id, "name": wf.name})
    return {"status": "ok", "message": f"Workflow '{wf.name}' approved for automation.", "workflow_id": workflow_id}

@router.post("/workflows/{workflow_id}/reject")
async def reject_workflow(workflow_id: str):
    wf = WorkflowMemory.get_workflow(workflow_id)
    if not wf:
        raise HTTPException(status_code=404, detail=f"Workflow {workflow_id} not found")
    
    WorkflowMemory.update_approval(workflow_id, "rejected")
    await ws_manager.broadcast("WORKFLOW_REJECTED", {"workflow_id": workflow_id, "name": wf.name})
    return {"status": "ok", "message": f"Workflow '{wf.name}' rejected.", "workflow_id": workflow_id}

@router.post("/workflows/{workflow_id}/execute")
async def execute_workflow(workflow_id: str, payload: Optional[Dict[str, Any]] = None):
    if control_state.emergency_stop:
        raise HTTPException(status_code=400, detail="Cannot execute workflow while Emergency Stop is engaged.")
    
    wf = WorkflowMemory.get_workflow(workflow_id)
    if not wf:
        raise HTTPException(status_code=404, detail=f"Workflow {workflow_id} not found")
    
    if wf.approval_status != "approved":
        raise HTTPException(status_code=400, detail=f"Execution blocked: Workflow '{wf.name}' is not approved (current status: '{wf.approval_status}'). Please approve the workflow first.")

    variables = None
    simulation_mode = None
    if payload and isinstance(payload, dict):
        if "variables" in payload:
            variables = payload.get("variables")
        else:
            variables = {k: v for k, v in payload.items() if k != "simulation_mode"}
        if "simulation_mode" in payload:
            simulation_mode = bool(payload.get("simulation_mode"))

    # Run workflow execution with strict guardrail verification
    execution = await WorkflowRunner.run_workflow(
        workflow_id=workflow_id,
        trigger_reason="Manual API trigger from UI",
        risk_approved=False,
        variables=variables,
        simulation_mode=simulation_mode
    )
    
    if execution.status == "failed":
        first_err = execution.results[0].error_message if execution.results else "Execution blocked or failed safety validation."
        raise HTTPException(status_code=400, detail=f"Execution failed: {first_err}")

    return {
        "status": "ok",
        "message": f"Execution for '{wf.name}' completed with status '{execution.status}'.",
        "execution_id": execution.id,
        "workflow_id": workflow_id,
        "execution_status": execution.status,
        "results": [r.dict() for r in execution.results]
    }


@router.get("/executions", response_model=List[WorkflowExecution])
async def list_executions(limit: int = 20):
    return ExecutionMemory.list_executions(limit=limit)
