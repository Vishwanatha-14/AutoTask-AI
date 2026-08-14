import asyncio
import random
import logging
from typing import Optional
from agent.observer.input_listener import RawUIEvent, InputListener
from agent.observer.window_listener import WindowListener
from agent.semantic.event_pipeline import EventPipeline
from agent.control_state import control_state

logger = logging.getLogger("agent.observer.manager")

SIMULATED_SCENARIOS = [
    # Scenario 1: Invoice Processing in Excel & Web Portal
    [
        RawUIEvent("CLICK", "DOUBLE_CLICK", "EXCEL.EXE", "Invoice_Batch_Aug2026.xlsx - Excel", "File_Invoice_104.pdf", "file_item", position=[120, 240], is_simulated=True),
        RawUIEvent("INPUT", "INPUT", "EXCEL.EXE", "Invoice_Batch_Aug2026.xlsx - Excel", "Invoice Amount Cell B4", "grid_cell", value="$1,450.00", position=[280, 150], is_simulated=True),
        RawUIEvent("CLICK", "CLICK", "EXCEL.EXE", "Invoice_Batch_Aug2026.xlsx - Excel", "Save Sheet", "toolbar_button", position=[45, 80], is_simulated=True),
        RawUIEvent("CLICK", "CLICK", "chrome.exe", "Accounts Payable - Internal Portal - Google Chrome", "Upload Invoice Data", "button", position=[520, 310], is_simulated=True),
        RawUIEvent("INPUT", "INPUT", "chrome.exe", "Accounts Payable - Internal Portal - Google Chrome", "Vendor Name Input", "text_input", value="Acme Logistics Corp", position=[540, 360], is_simulated=True),
        RawUIEvent("CLICK", "CLICK", "chrome.exe", "Accounts Payable - Internal Portal - Google Chrome", "Submit Voucher", "button", position=[600, 480], is_simulated=True),
    ],
    # Scenario 2: Email Reporting
    [
        RawUIEvent("CLICK", "CLICK", "OUTLOOK.EXE", "Inbox - Outlook", "New Email", "ribbon_button", position=[60, 110], is_simulated=True),
        RawUIEvent("INPUT", "INPUT", "OUTLOOK.EXE", "Untitled - Message (HTML)", "To...", "address_field", value="finance-team@company.com", position=[210, 180], is_simulated=True),
        RawUIEvent("INPUT", "INPUT", "OUTLOOK.EXE", "Untitled - Message (HTML)", "Subject", "text_input", value="Weekly Financial Summary - Aug 13", position=[210, 220], is_simulated=True),
        RawUIEvent("CLICK", "CLICK", "OUTLOOK.EXE", "Untitled - Message (HTML)", "Send", "button", position=[70, 140], is_simulated=True),
    ]
]

class ObserverManager:
    def __init__(self):
        self._task: Optional[asyncio.Task] = None
        self._is_running = False
        self.window_listener = WindowListener()

    def start(self):
        if self._is_running:
            return
        self._is_running = True
        self._task = asyncio.create_task(self._observation_loop())
        logger.info("ObserverManager background loop started.")

    def stop(self):
        self._is_running = False
        if self._task and not self._task.done():
            self._task.cancel()
        logger.info("ObserverManager background loop stopped.")

    async def _observation_loop(self):
        scenario_idx = 0
        step_idx = 0
        
        while self._is_running:
            try:
                if control_state.state != "observing" or control_state.pause_learning or control_state.emergency_stop:
                    await asyncio.sleep(1.0)
                    continue

                # Get current scenario steps
                current_scenario = SIMULATED_SCENARIOS[scenario_idx % len(SIMULATED_SCENARIOS)]
                raw_event = current_scenario[step_idx % len(current_scenario)]

                # Process through semantic event pipeline
                event = await EventPipeline.process_raw_event(raw_event)
                if event:
                    control_state.events_captured += 1

                step_idx += 1
                if step_idx >= len(current_scenario):
                    step_idx = 0
                    scenario_idx += 1

                await asyncio.sleep(2.5) # Capture interval
            except asyncio.CancelledError:
                break
            except Exception as e:
                logger.error("Error in observation loop: %s", e)
                await asyncio.sleep(2.0)

observer_manager = ObserverManager()
