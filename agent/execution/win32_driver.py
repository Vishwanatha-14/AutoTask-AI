"""
Native Win32 desktop automation driver for Phase 6 Execution Engine.
Implements SendInput keyboard/mouse automation, Win32 window and child control enumeration,
clipboard integration, and GDI desktop screenshot capture using pure ctypes standard library.
"""
import sys
import time
import os
import struct
import logging
from typing import Dict, List, Tuple, Optional, Any

logger = logging.getLogger("agent.execution.win32_driver")

IS_WINDOWS = sys.platform == "win32"

if IS_WINDOWS:
    import ctypes
    from ctypes import wintypes
else:
    # Non-Windows stub types so module imports cleanly anywhere
    ctypes = None
    wintypes = None


# -------------------------------------------------------------
# 1. Win32 Input Structures (SendInput)
# -------------------------------------------------------------

if IS_WINDOWS:
    class MOUSEINPUT(ctypes.Structure):
        _fields_ = [
            ("dx", wintypes.LONG),
            ("dy", wintypes.LONG),
            ("mouseData", wintypes.DWORD),
            ("dwFlags", wintypes.DWORD),
            ("time", wintypes.DWORD),
            ("dwExtraInfo", ctypes.c_size_t),
        ]

    class KEYBDINPUT(ctypes.Structure):
        _fields_ = [
            ("wVk", wintypes.WORD),
            ("wScan", wintypes.WORD),
            ("dwFlags", wintypes.DWORD),
            ("time", wintypes.DWORD),
            ("dwExtraInfo", ctypes.c_size_t),
        ]

    class HARDWAREINPUT(ctypes.Structure):
        _fields_ = [
            ("uMsg", wintypes.DWORD),
            ("wParamL", wintypes.WORD),
            ("wParamH", wintypes.WORD),
        ]

    class INPUT_UNION(ctypes.Union):
        _fields_ = [
            ("mi", MOUSEINPUT),
            ("ki", KEYBDINPUT),
            ("hi", HARDWAREINPUT),
        ]

    class INPUT(ctypes.Structure):
        _fields_ = [
            ("type", wintypes.DWORD),
            ("union", INPUT_UNION),
        ]

    class RECT(ctypes.Structure):
        _fields_ = [
            ("left", wintypes.LONG),
            ("top", wintypes.LONG),
            ("right", wintypes.LONG),
            ("bottom", wintypes.LONG),
        ]

    class POINT(ctypes.Structure):
        _fields_ = [
            ("x", wintypes.LONG),
            ("y", wintypes.LONG),
        ]

    class BITMAPINFOHEADER(ctypes.Structure):
        _fields_ = [
            ("biSize", wintypes.DWORD),
            ("biWidth", wintypes.LONG),
            ("biHeight", wintypes.LONG),
            ("biPlanes", wintypes.WORD),
            ("biBitCount", wintypes.WORD),
            ("biCompression", wintypes.DWORD),
            ("biSizeImage", wintypes.DWORD),
            ("biXPelsPerMeter", wintypes.LONG),
            ("biYPelsPerMeter", wintypes.LONG),
            ("biClrUsed", wintypes.DWORD),
            ("biClrImportant", wintypes.DWORD),
        ]

    # Input Constants
    INPUT_MOUSE = 0
    INPUT_KEYBOARD = 1
    INPUT_HARDWARE = 2

    KEYEVENTF_EXTENDEDKEY = 0x0001
    KEYEVENTF_KEYUP = 0x0002
    KEYEVENTF_UNICODE = 0x0004
    KEYEVENTF_SCANCODE = 0x0008

    MOUSEEVENTF_MOVE = 0x0001
    MOUSEEVENTF_LEFTDOWN = 0x0002
    MOUSEEVENTF_LEFTUP = 0x0004
    MOUSEEVENTF_RIGHTDOWN = 0x0008
    MOUSEEVENTF_RIGHTUP = 0x0010
    MOUSEEVENTF_MIDDLEDOWN = 0x0020
    MOUSEEVENTF_MIDDLEUP = 0x0040
    MOUSEEVENTF_WHEEL = 0x0800
    MOUSEEVENTF_ABSOLUTE = 0x8000

    # Window Constants
    SW_RESTORE = 9
    SW_SHOW = 5
    WM_CLOSE = 0x0010
    WM_SETTEXT = 0x000C
    WM_GETTEXT = 0x000D
    WM_GETTEXTLENGTH = 0x000E
    BM_CLICK = 0x00F5
    CF_UNICODETEXT = 13
    GMEM_MOVEABLE = 0x0002
    PROCESS_QUERY_LIMITED_INFORMATION = 0x1000

    WNDENUMPROC = ctypes.WINFUNCTYPE(wintypes.BOOL, wintypes.HWND, wintypes.LPARAM)

    # -------------------------------------------------------------
    # Explicit 64-bit / ARM64 Compatible ctypes API Signatures
    # -------------------------------------------------------------
    def _setup_win32_signatures():
        user32 = ctypes.windll.user32
        kernel32 = ctypes.windll.kernel32
        gdi32 = ctypes.windll.gdi32

        # User32 Window & Control APIs
        user32.FindWindowW.argtypes = [wintypes.LPCWSTR, wintypes.LPCWSTR]
        user32.FindWindowW.restype = wintypes.HWND

        user32.EnumWindows.argtypes = [WNDENUMPROC, wintypes.LPARAM]
        user32.EnumWindows.restype = wintypes.BOOL

        user32.EnumChildWindows.argtypes = [wintypes.HWND, WNDENUMPROC, wintypes.LPARAM]
        user32.EnumChildWindows.restype = wintypes.BOOL

        user32.GetWindowTextLengthW.argtypes = [wintypes.HWND]
        user32.GetWindowTextLengthW.restype = ctypes.c_int

        user32.GetWindowTextW.argtypes = [wintypes.HWND, wintypes.LPWSTR, ctypes.c_int]
        user32.GetWindowTextW.restype = ctypes.c_int

        user32.GetClassNameW.argtypes = [wintypes.HWND, wintypes.LPWSTR, ctypes.c_int]
        user32.GetClassNameW.restype = ctypes.c_int

        user32.GetWindowRect.argtypes = [wintypes.HWND, ctypes.POINTER(RECT)]
        user32.GetWindowRect.restype = wintypes.BOOL

        user32.GetForegroundWindow.argtypes = []
        user32.GetForegroundWindow.restype = wintypes.HWND

        user32.SetForegroundWindow.argtypes = [wintypes.HWND]
        user32.SetForegroundWindow.restype = wintypes.BOOL

        user32.ShowWindow.argtypes = [wintypes.HWND, ctypes.c_int]
        user32.ShowWindow.restype = wintypes.BOOL

        user32.IsWindowVisible.argtypes = [wintypes.HWND]
        user32.IsWindowVisible.restype = wintypes.BOOL

        user32.PostMessageW.argtypes = [wintypes.HWND, wintypes.UINT, wintypes.WPARAM, wintypes.LPARAM]
        user32.PostMessageW.restype = wintypes.BOOL

        user32.GetWindowThreadProcessId.argtypes = [wintypes.HWND, ctypes.POINTER(wintypes.DWORD)]
        user32.GetWindowThreadProcessId.restype = wintypes.DWORD

        user32.GetSystemMetrics.argtypes = [ctypes.c_int]
        user32.GetSystemMetrics.restype = ctypes.c_int

        # User32 Input APIs
        user32.SetCursorPos.argtypes = [ctypes.c_int, ctypes.c_int]
        user32.SetCursorPos.restype = wintypes.BOOL

        user32.SendInput.argtypes = [wintypes.UINT, ctypes.POINTER(INPUT), ctypes.c_int]
        user32.SendInput.restype = wintypes.UINT

        # User32 Clipboard APIs
        user32.OpenClipboard.argtypes = [wintypes.HWND]
        user32.OpenClipboard.restype = wintypes.BOOL

        user32.CloseClipboard.argtypes = []
        user32.CloseClipboard.restype = wintypes.BOOL

        user32.EmptyClipboard.argtypes = []
        user32.EmptyClipboard.restype = wintypes.BOOL

        user32.GetClipboardData.argtypes = [wintypes.UINT]
        user32.GetClipboardData.restype = wintypes.HANDLE

        user32.SetClipboardData.argtypes = [wintypes.UINT, wintypes.HANDLE]
        user32.SetClipboardData.restype = wintypes.HANDLE

        # User32 GDI Display APIs
        user32.GetDC.argtypes = [wintypes.HWND]
        user32.GetDC.restype = wintypes.HDC

        user32.ReleaseDC.argtypes = [wintypes.HWND, wintypes.HDC]
        user32.ReleaseDC.restype = ctypes.c_int

        # Kernel32 Process & Memory APIs
        kernel32.OpenProcess.argtypes = [wintypes.DWORD, wintypes.BOOL, wintypes.DWORD]
        kernel32.OpenProcess.restype = wintypes.HANDLE

        kernel32.CloseHandle.argtypes = [wintypes.HANDLE]
        kernel32.CloseHandle.restype = wintypes.BOOL

        if hasattr(kernel32, "QueryFullProcessImageNameW"):
            kernel32.QueryFullProcessImageNameW.argtypes = [
                wintypes.HANDLE,
                wintypes.DWORD,
                wintypes.LPWSTR,
                ctypes.POINTER(wintypes.DWORD)
            ]
            kernel32.QueryFullProcessImageNameW.restype = wintypes.BOOL

        kernel32.GlobalAlloc.argtypes = [wintypes.UINT, ctypes.c_size_t]
        kernel32.GlobalAlloc.restype = wintypes.HGLOBAL

        kernel32.GlobalLock.argtypes = [wintypes.HGLOBAL]
        kernel32.GlobalLock.restype = wintypes.LPVOID

        kernel32.GlobalUnlock.argtypes = [wintypes.HGLOBAL]
        kernel32.GlobalUnlock.restype = wintypes.BOOL

        kernel32.GlobalFree.argtypes = [wintypes.HGLOBAL]
        kernel32.GlobalFree.restype = wintypes.HGLOBAL

        # GDI32 APIs
        gdi32.CreateCompatibleDC.argtypes = [wintypes.HDC]
        gdi32.CreateCompatibleDC.restype = wintypes.HDC

        gdi32.DeleteDC.argtypes = [wintypes.HDC]
        gdi32.DeleteDC.restype = wintypes.BOOL

        gdi32.CreateCompatibleBitmap.argtypes = [wintypes.HDC, ctypes.c_int, ctypes.c_int]
        gdi32.CreateCompatibleBitmap.restype = wintypes.HBITMAP

        gdi32.SelectObject.argtypes = [wintypes.HDC, wintypes.HGDIOBJ]
        gdi32.SelectObject.restype = wintypes.HGDIOBJ

        gdi32.DeleteObject.argtypes = [wintypes.HGDIOBJ]
        gdi32.DeleteObject.restype = wintypes.BOOL

        gdi32.BitBlt.argtypes = [
            wintypes.HDC,
            ctypes.c_int,
            ctypes.c_int,
            ctypes.c_int,
            ctypes.c_int,
            wintypes.HDC,
            ctypes.c_int,
            ctypes.c_int,
            wintypes.DWORD
        ]
        gdi32.BitBlt.restype = wintypes.BOOL

        gdi32.GetDIBits.argtypes = [
            wintypes.HDC,
            wintypes.HBITMAP,
            wintypes.UINT,
            wintypes.UINT,
            wintypes.LPVOID,
            ctypes.POINTER(BITMAPINFOHEADER),
            wintypes.UINT
        ]
        gdi32.GetDIBits.restype = ctypes.c_int

    try:
        _setup_win32_signatures()
    except Exception as e:
        logger.warning("Error initializing Win32 ctypes signatures: %s", e)


# -------------------------------------------------------------
# 2. Virtual Key Mapping
# -------------------------------------------------------------

VK_MAP: Dict[str, int] = {
    # Standard Keys
    "enter": 0x0D,
    "return": 0x0D,
    "tab": 0x09,
    "esc": 0x1B,
    "escape": 0x1B,
    "backspace": 0x08,
    "back": 0x08,
    "delete": 0x2E,
    "del": 0x2E,
    "space": 0x20,
    "spacebar": 0x20,
    # Navigation
    "up": 0x26,
    "down": 0x28,
    "left": 0x25,
    "right": 0x27,
    "home": 0x24,
    "end": 0x23,
    "pageup": 0x21,
    "pgup": 0x21,
    "pagedown": 0x22,
    "pgdn": 0x22,
    "insert": 0x2D,
    "ins": 0x2D,
    # Modifiers
    "ctrl": 0x11,
    "control": 0x11,
    "lctrl": 0xA2,
    "rctrl": 0xA3,
    "shift": 0x10,
    "lshift": 0xA0,
    "rshift": 0xA1,
    "alt": 0x12,
    "lalt": 0xA4,
    "ralt": 0xA5,
    "win": 0x5B,
    "windows": 0x5B,
    "lwin": 0x5B,
    "rwin": 0x5C,
    # Toggles
    "capslock": 0x14,
    "numlock": 0x90,
    "scrolllock": 0x91,
    "printscreen": 0x2C,
    "prtsc": 0x2C,
    # Function Keys
    "f1": 0x70,
    "f2": 0x71,
    "f3": 0x72,
    "f4": 0x73,
    "f5": 0x74,
    "f6": 0x75,
    "f7": 0x76,
    "f8": 0x77,
    "f9": 0x78,
    "f10": 0x79,
    "f11": 0x7A,
    "f12": 0x7B,
}

# Add Alpha Keys (A-Z)
for c in range(ord('a'), ord('z') + 1):
    VK_MAP[chr(c)] = ord(chr(c).upper())

# Add Numeric Keys (0-9)
for n in range(ord('0'), ord('9') + 1):
    VK_MAP[chr(n)] = ord(chr(n))


class Win32Driver:
    """
    Direct Win32 native driver using ctypes.
    Only active when running on Windows (sys.platform == 'win32').
    """

    @classmethod
    def is_available(cls) -> bool:
        return IS_WINDOWS and ctypes is not None

    # -------------------------------------------------------------
    # Window Targeting Primitives (Win32 Window Enumeration)
    # -------------------------------------------------------------

    @classmethod
    def find_window(cls, query: str) -> Optional[int]:
        """
        Finds a top-level window by exact title, partial/case-insensitive title, or process name.
        Returns the window handle (HWND) or None.
        """
        if not cls.is_available() or not query:
            return None

        query_clean = str(query).strip().lower()
        user32 = ctypes.windll.user32
        kernel32 = ctypes.windll.kernel32

        # 1. Try exact match first
        hwnd_exact = user32.FindWindowW(None, str(query))
        if hwnd_exact:
            return int(hwnd_exact)

        matched_hwnd = None

        # 2. Enumerate all top-level windows for partial / substring / process match
        WNDENUMPROC_TYPE = ctypes.WINFUNCTYPE(wintypes.BOOL, wintypes.HWND, wintypes.LPARAM)

        def enum_callback(hwnd, lparam):
            nonlocal matched_hwnd
            if not user32.IsWindowVisible(hwnd):
                return True

            length = user32.GetWindowTextLengthW(hwnd)
            if length > 0:
                buff = ctypes.create_unicode_buffer(length + 1)
                user32.GetWindowTextW(hwnd, buff, length + 1)
                title = buff.value.strip()
                title_lower = title.lower()

                if query_clean in title_lower:
                    matched_hwnd = int(hwnd)
                    return False  # Stop enumeration

            # Also check process name if query looks like an executable (e.g. notepad.exe)
            if query_clean.endswith(".exe"):
                pid = wintypes.DWORD()
                user32.GetWindowThreadProcessId(hwnd, ctypes.byref(pid))
                if pid.value:
                    hproc = kernel32.OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, False, pid.value)
                    if hproc:
                        exe_buff = ctypes.create_unicode_buffer(512)
                        size = wintypes.DWORD(512)
                        if hasattr(kernel32, "QueryFullProcessImageNameW"):
                            if kernel32.QueryFullProcessImageNameW(hproc, 0, exe_buff, ctypes.byref(size)):
                                exe_name = os.path.basename(exe_buff.value).lower()
                                if exe_name == query_clean:
                                    matched_hwnd = int(hwnd)
                                    kernel32.CloseHandle(hproc)
                                    return False
                        kernel32.CloseHandle(hproc)

            return True

        cb = WNDENUMPROC_TYPE(enum_callback)
        user32.EnumWindows(cb, 0)
        return matched_hwnd

    @classmethod
    def activate_window(cls, hwnd: int) -> bool:
        """Brings the given window handle to the foreground and verifies result."""
        if not cls.is_available() or not hwnd:
            return False
        user32 = ctypes.windll.user32
        user32.ShowWindow(hwnd, SW_RESTORE)
        ret = bool(user32.SetForegroundWindow(hwnd))
        time.sleep(0.05)
        return ret

    @classmethod
    def close_window(cls, hwnd: int) -> bool:
        """Closes the given window handle gracefully via WM_CLOSE."""
        if not cls.is_available() or not hwnd:
            return False
        ret = bool(ctypes.windll.user32.PostMessageW(hwnd, WM_CLOSE, 0, 0))
        return ret

    # -------------------------------------------------------------
    # Child UI Element Targeting (Win32 Child Control Enumeration)
    # -------------------------------------------------------------

    @classmethod
    def find_child_element(cls, parent_hwnd: Optional[int], target_name: str) -> Optional[Tuple[int, int]]:
        """
        Enumerates child controls within a parent window to find a target element by text/class.
        Returns the screen center coordinates (x, y) of the matched control, or None.
        """
        if not cls.is_available() or not target_name:
            return None

        user32 = ctypes.windll.user32
        if not parent_hwnd or parent_hwnd == 0:
            parent_hwnd = user32.GetForegroundWindow()
            if not parent_hwnd:
                return None

        target_clean = str(target_name).strip().lower()
        matched_coords = None

        WNDENUMPROC_TYPE = ctypes.WINFUNCTYPE(wintypes.BOOL, wintypes.HWND, wintypes.LPARAM)

        def enum_child_callback(hwnd, lparam):
            nonlocal matched_coords
            if not user32.IsWindowVisible(hwnd):
                return True

            # Get control text
            length = user32.GetWindowTextLengthW(hwnd)
            text_val = ""
            if length > 0:
                buff = ctypes.create_unicode_buffer(length + 1)
                user32.GetWindowTextW(hwnd, buff, length + 1)
                text_val = buff.value.strip().lower()

            # Get control class name (Button, Edit, ComboBox, etc.)
            class_buff = ctypes.create_unicode_buffer(256)
            user32.GetClassNameW(hwnd, class_buff, 256)
            class_name = class_buff.value.strip().lower()

            # Check match against target name
            if target_clean in text_val or (target_clean == "button" and "button" in class_name) or (target_clean == "edit" and "edit" in class_name):
                rect = RECT()
                if user32.GetWindowRect(hwnd, ctypes.byref(rect)):
                    width = rect.right - rect.left
                    height = rect.bottom - rect.top
                    if width > 0 and height > 0:
                        cx = rect.left + (width // 2)
                        cy = rect.top + (height // 2)
                        matched_coords = (cx, cy)
                        return False

            return True

        cb = WNDENUMPROC_TYPE(enum_child_callback)
        user32.EnumChildWindows(parent_hwnd, cb, 0)
        return matched_coords

    # -------------------------------------------------------------
    # Keyboard Automation (SendInput with UTF-16 surrogate support)
    # -------------------------------------------------------------

    @classmethod
    def send_unicode_char(cls, char: str) -> bool:
        """
        Sends Unicode character(s) directly via SendInput.
        Correctly handles BMP characters and UTF-16 surrogate pairs for astral planes.
        Returns True if and only if all SendInput events succeeded.
        """
        if not cls.is_available() or not char:
            return False
        user32 = ctypes.windll.user32

        # Convert character into 16-bit UTF-16 code units
        utf16_bytes = str(char).encode("utf-16le")
        num_units = len(utf16_bytes) // 2
        if num_units == 0:
            return True

        code_units = struct.unpack(f"<{num_units}H", utf16_bytes)
        for unit in code_units:
            inp_down = INPUT(type=INPUT_KEYBOARD)
            inp_down.union.ki = KEYBDINPUT(wVk=0, wScan=unit, dwFlags=KEYEVENTF_UNICODE, time=0, dwExtraInfo=0)

            inp_up = INPUT(type=INPUT_KEYBOARD)
            inp_up.union.ki = KEYBDINPUT(wVk=0, wScan=unit, dwFlags=KEYEVENTF_UNICODE | KEYEVENTF_KEYUP, time=0, dwExtraInfo=0)

            inputs = (INPUT * 2)(inp_down, inp_up)
            ret = user32.SendInput(2, inputs, ctypes.sizeof(INPUT))
            if ret != 2:
                logger.warning("SendInput failed for unicode unit 0x%04X (ret: %d != 2)", unit, ret)
                return False

        return True

    @classmethod
    def type_text(cls, text: str) -> bool:
        """
        Types a string of text into the foreground window using SendInput.
        Handles full Unicode including UTF-16 surrogate pairs.
        Returns False if any character insertion fails.
        """
        if not cls.is_available() or text is None:
            return False
        for ch in str(text):
            if not cls.send_unicode_char(ch):
                return False
            time.sleep(0.005)
        return True

    @classmethod
    def press_key(cls, key_name: str) -> bool:
        """
        Presses and releases a single virtual key.
        Inspects SendInput return value to guarantee OS event insertion.
        """
        if not cls.is_available() or not key_name:
            return False

        key_clean = str(key_name).strip().lower()
        vk_code = VK_MAP.get(key_clean)
        if not vk_code:
            logger.warning("Unsupported virtual key name: '%s'", key_name)
            return False

        user32 = ctypes.windll.user32

        # Key down
        inp_down = INPUT(type=INPUT_KEYBOARD)
        inp_down.union.ki = KEYBDINPUT(wVk=vk_code, wScan=0, dwFlags=0, time=0, dwExtraInfo=0)

        # Key up
        inp_up = INPUT(type=INPUT_KEYBOARD)
        inp_up.union.ki = KEYBDINPUT(wVk=vk_code, wScan=0, dwFlags=KEYEVENTF_KEYUP, time=0, dwExtraInfo=0)

        inputs = (INPUT * 2)(inp_down, inp_up)
        ret = user32.SendInput(2, inputs, ctypes.sizeof(INPUT))
        if ret != 2:
            logger.warning("SendInput failed for key '%s' (ret: %d != 2)", key_name, ret)
            return False
        return True

    @classmethod
    def hotkey(cls, combo: str) -> bool:
        """
        Executes a key shortcut combination (e.g. 'ctrl+s', 'ctrl+shift+s', 'alt+tab').
        Presses keys down in sequence, checks return values, then releases in reverse sequence.
        """
        if not cls.is_available() or not combo:
            return False

        parts = [p.strip().lower() for p in str(combo).split("+") if p.strip()]
        if not parts:
            return False

        vk_codes = []
        for p in parts:
            vk = VK_MAP.get(p)
            if not vk:
                logger.warning("Unsupported key in hotkey combo '%s': '%s'", combo, p)
                return False
            vk_codes.append(vk)

        user32 = ctypes.windll.user32

        # 1. Press all keys down in order
        for vk in vk_codes:
            inp = INPUT(type=INPUT_KEYBOARD)
            inp.union.ki = KEYBDINPUT(wVk=vk, wScan=0, dwFlags=0, time=0, dwExtraInfo=0)
            ret = user32.SendInput(1, ctypes.byref(inp), ctypes.sizeof(INPUT))
            if ret != 1:
                logger.warning("SendInput key-down failed for vk 0x%02X", vk)
                return False
            time.sleep(0.01)

        time.sleep(0.05)

        # 2. Release all keys in reverse order
        all_released = True
        for vk in reversed(vk_codes):
            inp = INPUT(type=INPUT_KEYBOARD)
            inp.union.ki = KEYBDINPUT(wVk=vk, wScan=0, dwFlags=KEYEVENTF_KEYUP, time=0, dwExtraInfo=0)
            ret = user32.SendInput(1, ctypes.byref(inp), ctypes.sizeof(INPUT))
            if ret != 1:
                logger.warning("SendInput key-up failed for vk 0x%02X", vk)
                all_released = False
            time.sleep(0.01)

        return all_released

    @classmethod
    def clear_text(cls) -> bool:
        """Clears text in the active control by sending Ctrl+A then Backspace."""
        if not cls.is_available():
            return False
        if not cls.hotkey("ctrl+a"):
            return False
        time.sleep(0.02)
        return cls.press_key("backspace")

    # -------------------------------------------------------------
    # Mouse Automation (SendInput / SetCursorPos)
    # -------------------------------------------------------------

    @classmethod
    def set_cursor_pos(cls, x: int, y: int) -> bool:
        if not cls.is_available():
            return False
        return bool(ctypes.windll.user32.SetCursorPos(int(x), int(y)))

    @classmethod
    def mouse_click(cls, x: Optional[int] = None, y: Optional[int] = None) -> bool:
        """Dispatches a left mouse click at (x, y) or current position."""
        if not cls.is_available():
            return False
        user32 = ctypes.windll.user32
        if x is not None and y is not None:
            if not user32.SetCursorPos(int(x), int(y)):
                return False

        inp_down = INPUT(type=INPUT_MOUSE)
        inp_down.union.mi = MOUSEINPUT(dx=0, dy=0, mouseData=0, dwFlags=MOUSEEVENTF_LEFTDOWN, time=0, dwExtraInfo=0)

        inp_up = INPUT(type=INPUT_MOUSE)
        inp_up.union.mi = MOUSEINPUT(dx=0, dy=0, mouseData=0, dwFlags=MOUSEEVENTF_LEFTUP, time=0, dwExtraInfo=0)

        ret_down = user32.SendInput(1, ctypes.byref(inp_down), ctypes.sizeof(INPUT))
        if ret_down != 1:
            return False
        time.sleep(0.03)
        ret_up = user32.SendInput(1, ctypes.byref(inp_up), ctypes.sizeof(INPUT))
        if ret_up != 1:
            return False
        return True

    @classmethod
    def mouse_double_click(cls, x: Optional[int] = None, y: Optional[int] = None) -> bool:
        """Dispatches two rapid left mouse clicks."""
        if not cls.is_available():
            return False
        if not cls.mouse_click(x, y):
            return False
        time.sleep(0.05)
        return cls.mouse_click(x, y)

    @classmethod
    def mouse_right_click(cls, x: Optional[int] = None, y: Optional[int] = None) -> bool:
        """Dispatches a right mouse click."""
        if not cls.is_available():
            return False
        user32 = ctypes.windll.user32
        if x is not None and y is not None:
            if not user32.SetCursorPos(int(x), int(y)):
                return False

        inp_down = INPUT(type=INPUT_MOUSE)
        inp_down.union.mi = MOUSEINPUT(dx=0, dy=0, mouseData=0, dwFlags=MOUSEEVENTF_RIGHTDOWN, time=0, dwExtraInfo=0)

        inp_up = INPUT(type=INPUT_MOUSE)
        inp_up.union.mi = MOUSEINPUT(dx=0, dy=0, mouseData=0, dwFlags=MOUSEEVENTF_RIGHTUP, time=0, dwExtraInfo=0)

        ret_down = user32.SendInput(1, ctypes.byref(inp_down), ctypes.sizeof(INPUT))
        if ret_down != 1:
            return False
        time.sleep(0.03)
        ret_up = user32.SendInput(1, ctypes.byref(inp_up), ctypes.sizeof(INPUT))
        if ret_up != 1:
            return False
        return True

    @classmethod
    def mouse_scroll(cls, direction: str = "down", amount: int = 3) -> bool:
        """Dispatches a mouse wheel scroll event."""
        if not cls.is_available():
            return False
        user32 = ctypes.windll.user32
        clicks = int(amount) if amount else 3
        delta = 120 * clicks if direction.lower() == "up" else -120 * clicks

        inp = INPUT(type=INPUT_MOUSE)
        inp.union.mi = MOUSEINPUT(dx=0, dy=0, mouseData=delta, dwFlags=MOUSEEVENTF_WHEEL, time=0, dwExtraInfo=0)
        ret = user32.SendInput(1, ctypes.byref(inp), ctypes.sizeof(INPUT))
        return ret == 1

    # -------------------------------------------------------------
    # Clipboard Integration
    # -------------------------------------------------------------

    @classmethod
    def get_clipboard_text(cls) -> Optional[str]:
        """Safely reads Unicode text from the Windows clipboard."""
        if not cls.is_available():
            return None
        user32 = ctypes.windll.user32
        kernel32 = ctypes.windll.kernel32

        if not user32.OpenClipboard(None):
            return None

        try:
            h_data = user32.GetClipboardData(CF_UNICODETEXT)
            if not h_data:
                return None
            p_data = kernel32.GlobalLock(h_data)
            if not p_data:
                return None
            try:
                text = ctypes.c_wchar_p(p_data).value
                return text
            finally:
                kernel32.GlobalUnlock(h_data)
        finally:
            user32.CloseClipboard()

    @classmethod
    def set_clipboard_text(cls, text: str) -> bool:
        """Safely sets Unicode text to the Windows clipboard."""
        if not cls.is_available() or text is None:
            return False
        user32 = ctypes.windll.user32
        kernel32 = ctypes.windll.kernel32

        text_str = str(text)
        text_bytes = (text_str + "\0").encode("utf-16le")
        buffer_size = len(text_bytes)

        h_global = kernel32.GlobalAlloc(GMEM_MOVEABLE, buffer_size)
        if not h_global:
            return False

        p_global = kernel32.GlobalLock(h_global)
        if not p_global:
            kernel32.GlobalFree(h_global)
            return False

        ctypes.memmove(p_global, text_bytes, buffer_size)
        kernel32.GlobalUnlock(h_global)

        if not user32.OpenClipboard(None):
            kernel32.GlobalFree(h_global)
            return False

        try:
            if not user32.EmptyClipboard():
                kernel32.GlobalFree(h_global)
                return False
            h_res = user32.SetClipboardData(CF_UNICODETEXT, h_global)
            if not h_res:
                kernel32.GlobalFree(h_global)
                return False
            return True
        finally:
            user32.CloseClipboard()

    # -------------------------------------------------------------
    # Desktop Screenshot Capture (GDI / ctypes)
    # -------------------------------------------------------------

    @classmethod
    def capture_screenshot(cls, destination_path: str) -> Optional[str]:
        """
        Captures an actual bitmap screenshot of the primary display using native GDI and saves to file.
        Returns the saved file path on success, or None on failure.
        """
        if not cls.is_available() or not destination_path:
            return None

        try:
            user32 = ctypes.windll.user32
            gdi32 = ctypes.windll.gdi32

            # Ensure parent directory exists
            os.makedirs(os.path.dirname(os.path.abspath(destination_path)), exist_ok=True)

            width = user32.GetSystemMetrics(0)   # SM_CXSCREEN
            height = user32.GetSystemMetrics(1)  # SM_CYSCREEN

            if width <= 0 or height <= 0:
                return None

            # Get desktop DC and create compatible memory DC
            hdc_screen = user32.GetDC(0)
            if not hdc_screen:
                return None

            hdc_mem = gdi32.CreateCompatibleDC(hdc_screen)
            if not hdc_mem:
                user32.ReleaseDC(0, hdc_screen)
                return None

            hbmp = gdi32.CreateCompatibleBitmap(hdc_screen, width, height)
            if not hbmp:
                gdi32.DeleteDC(hdc_mem)
                user32.ReleaseDC(0, hdc_screen)
                return None

            h_old_bmp = gdi32.SelectObject(hdc_mem, hbmp)

            # Copy screen pixels to bitmap
            SRCCOPY = 0x00CC0020
            blt_res = gdi32.BitBlt(hdc_mem, 0, 0, width, height, hdc_screen, 0, 0, SRCCOPY)
            if not blt_res:
                gdi32.SelectObject(hdc_mem, h_old_bmp)
                gdi32.DeleteObject(hbmp)
                gdi32.DeleteDC(hdc_mem)
                user32.ReleaseDC(0, hdc_screen)
                return None

            bih = BITMAPINFOHEADER()
            bih.biSize = ctypes.sizeof(BITMAPINFOHEADER)
            bih.biWidth = width
            bih.biHeight = height  # Bottom-up standard BMP
            bih.biPlanes = 1
            bih.biBitCount = 24    # 24-bit RGB
            bih.biCompression = 0  # BI_RGB

            # Calculate row stride aligned to 4 bytes
            row_stride = ((width * 3 + 3) // 4) * 4
            image_size = row_stride * height
            bih.biSizeImage = image_size

            buf = ctypes.create_string_buffer(image_size)
            lines_copied = gdi32.GetDIBits(hdc_mem, hbmp, 0, height, buf, ctypes.byref(bih), 0)

            # Clean up GDI handles
            gdi32.SelectObject(hdc_mem, h_old_bmp)
            gdi32.DeleteObject(hbmp)
            gdi32.DeleteDC(hdc_mem)
            user32.ReleaseDC(0, hdc_screen)

            if lines_copied != height:
                logger.warning("GetDIBits failed to copy all scan lines (%d != %d)", lines_copied, height)
                return None

            # Construct BMP file header
            bf_type = 0x4D42  # 'BM'
            bf_off_bits = 14 + 40
            bf_size = bf_off_bits + image_size
            file_header = struct.pack("<HIHHI", bf_type, bf_size, 0, 0, bf_off_bits)
            info_header = struct.pack("<IIIHHIIIIII",
                bih.biSize, bih.biWidth, bih.biHeight, bih.biPlanes,
                bih.biBitCount, bih.biCompression, bih.biSizeImage,
                bih.biXPelsPerMeter, bih.biYPelsPerMeter, bih.biClrUsed, bih.biClrImportant
            )

            target_file = destination_path if destination_path.endswith(".bmp") else destination_path.rsplit(".", 1)[0] + ".bmp"
            with open(target_file, "wb") as f:
                f.write(file_header)
                f.write(info_header)
                f.write(buf.raw)

            if os.path.exists(target_file) and os.path.getsize(target_file) > 54:
                return target_file
            return None

        except Exception as e:
            logger.warning("Real GDI screenshot capture failed: %s", e)
            return None
