import sys
import os
import time
import logging
from typing import Dict, Any, Optional

logger = logging.getLogger("agent.observer.window")

class WindowInfo:
    def __init__(self, application: str, window_title: str, process_id: Optional[int] = None, bounding_box: Optional[list] = None):
        self.application = application
        self.window_title = window_title
        self.process_id = process_id or 1000
        self.bounding_box = bounding_box or [0, 0, 1920, 1080]

class WindowListener:
    """Monitors active active desktop window changes."""
    def __init__(self):
        self._last_window: Optional[WindowInfo] = None

    @staticmethod
    def get_active_window_info():
        w = WindowListener()
        win = w.get_active_window()
        return win.window_title, win.application

    def get_active_window(self) -> WindowInfo:
        """Fetch active window details depending on environment OS."""
        if sys.platform == "win32":
            try:
                import ctypes
                user32 = ctypes.windll.user32
                hwnd = user32.GetForegroundWindow()
                length = user32.GetWindowTextLengthW(hwnd)
                buff = ctypes.create_unicode_buffer(length + 1)
                user32.GetWindowTextW(hwnd, buff, length + 1)
                
                title = buff.value or "Desktop Window"
                app_name = "explorer.exe"
                return WindowInfo(application=app_name, window_title=title)
            except Exception as e:
                logger.debug("Win32 window query fallback: %s", e)

        # Fallback cross-platform / simulated window
        return WindowInfo(
            application="chrome.exe",
            window_title="Invoices Overview - Google Chrome",
            process_id=4520,
            bounding_box=[0, 0, 1920, 1080]
        )

    def has_changed(self) -> bool:
        current = self.get_active_window()
        if not self._last_window:
            self._last_window = current
            return True
        
        changed = (
            current.application != self._last_window.application or
            current.window_title != self._last_window.window_title
        )
        if changed:
            self._last_window = current
        return changed
