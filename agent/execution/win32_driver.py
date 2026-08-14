"""
Native Win32 desktop automation driver for Phase 6 Execution Engine.
Implements SendInput keyboard/mouse automation, window targeting, child control UIA/Win32 locator,
clipboard integration, and GDI desktop screenshot capture using pure ctypes standard library.
"""
import sys
import time
import os
import struct
import logging
from typing import Dict, List, Tuple, Optional, Any
from dataclasses import dataclass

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
    # Window Targeting Primitives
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
        if hwnd_exact != 0:
            return hwnd_exact

        matched_hwnd = None

        # 2. Enumerate all top-level windows for partial / substring / process match
        WNDENUMPROC = ctypes.WINFUNCTYPE(wintypes.BOOL, wintypes.HWND, wintypes.LPARAM)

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
                    matched_hwnd = hwnd
                    return False  # Stop enumeration

            # Also check process name if query looks like an executable (e.g. notepad.exe)
            if query_clean.endswith(".exe"):
                pid = wintypes.DWORD()
                user32.GetWindowThreadProcessId(hwnd, ctypes.byref(pid))
                if pid.value:
                    hproc = kernel32.OpenProcess(0x1000, False, pid.value)  # PROCESS_QUERY_LIMITED_INFORMATION
                    if hproc:
                        exe_buff = ctypes.create_unicode_buffer(512)
                        size = wintypes.DWORD(512)
                        if hasattr(kernel32, "QueryFullProcessImageNameW"):
                            if kernel32.QueryFullProcessImageNameW(hproc, 0, exe_buff, ctypes.byref(size)):
                                exe_name = os.path.basename(exe_buff.value).lower()
                                if exe_name == query_clean:
                                    matched_hwnd = hwnd
                                    kernel32.CloseHandle(hproc)
                                    return False
                        kernel32.CloseHandle(hproc)

            return True

        cb = WNDENUMPROC(enum_callback)
        user32.EnumWindows(cb, 0)
        return matched_hwnd

    @classmethod
    def activate_window(cls, hwnd: int) -> bool:
        """Brings the given window handle to the foreground."""
        if not cls.is_available() or not hwnd:
            return False
        user32 = ctypes.windll.user32
        user32.ShowWindow(hwnd, SW_RESTORE)
        user32.SetForegroundWindow(hwnd)
        time.sleep(0.05)
        return True

    @classmethod
    def close_window(cls, hwnd: int) -> bool:
        """Closes the given window handle gracefully via WM_CLOSE."""
        if not cls.is_available() or not hwnd:
            return False
        ctypes.windll.user32.PostMessageW(hwnd, WM_CLOSE, 0, 0)
        return True

    # -------------------------------------------------------------
    # Child UI Element Targeting (UIA / Win32 Control Tree)
    # -------------------------------------------------------------

    @classmethod
    def find_child_element(cls, parent_hwnd: Optional[int], target_name: str) -> Optional[Tuple[int, int]]:
        """
        Enumerates child controls within a parent window to find a target element by text/class/ID.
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

        WNDENUMPROC = ctypes.WINFUNCTYPE(wintypes.BOOL, wintypes.HWND, wintypes.LPARAM)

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

        cb = WNDENUMPROC(enum_child_callback)
        user32.EnumChildWindows(parent_hwnd, cb, 0)
        return matched_coords

    # -------------------------------------------------------------
    # Keyboard Automation (SendInput)
    # -------------------------------------------------------------

    @classmethod
    def send_unicode_char(cls, char: str) -> None:
        """Sends a single Unicode character directly via SendInput."""
        if not cls.is_available():
            return
        user32 = ctypes.windll.user32
        code = ord(char)

        inp_down = INPUT(type=INPUT_KEYBOARD)
        inp_down.union.ki = KEYBDINPUT(wVk=0, wScan=code, dwFlags=KEYEVENTF_UNICODE, time=0, dwExtraInfo=0)

        inp_up = INPUT(type=INPUT_KEYBOARD)
        inp_up.union.ki = KEYBDINPUT(wVk=0, wScan=code, dwFlags=KEYEVENTF_UNICODE | KEYEVENTF_KEYUP, time=0, dwExtraInfo=0)

        inputs = (INPUT * 2)(inp_down, inp_up)
        user32.SendInput(2, inputs, ctypes.sizeof(INPUT))

    @classmethod
    def type_text(cls, text: str) -> bool:
        """Types a string of text into the foreground window."""
        if not cls.is_available() or text is None:
            return False
        for ch in str(text):
            cls.send_unicode_char(ch)
            time.sleep(0.01)
        return True

    @classmethod
    def press_key(cls, key_name: str) -> bool:
        """Presses and releases a single virtual key."""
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
        user32.SendInput(2, inputs, ctypes.sizeof(INPUT))
        return True

    @classmethod
    def hotkey(cls, combo: str) -> bool:
        """
        Executes a key shortcut combination (e.g. 'ctrl+s', 'ctrl+shift+s', 'alt+tab').
        Presses keys down in sequence, then releases in reverse sequence.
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
            user32.SendInput(1, ctypes.byref(inp), ctypes.sizeof(INPUT))
            time.sleep(0.01)

        time.sleep(0.05)

        # 2. Release all keys in reverse order
        for vk in reversed(vk_codes):
            inp = INPUT(type=INPUT_KEYBOARD)
            inp.union.ki = KEYBDINPUT(wVk=vk, wScan=0, dwFlags=KEYEVENTF_KEYUP, time=0, dwExtraInfo=0)
            user32.SendInput(1, ctypes.byref(inp), ctypes.sizeof(INPUT))
            time.sleep(0.01)

        return True

    @classmethod
    def clear_text(cls) -> bool:
        """Clears text in the active control by sending Ctrl+A then Backspace."""
        if not cls.is_available():
            return False
        cls.hotkey("ctrl+a")
        time.sleep(0.02)
        cls.press_key("backspace")
        return True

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
            user32.SetCursorPos(int(x), int(y))

        inp_down = INPUT(type=INPUT_MOUSE)
        inp_down.union.mi = MOUSEINPUT(dx=0, dy=0, mouseData=0, dwFlags=MOUSEEVENTF_LEFTDOWN, time=0, dwExtraInfo=0)

        inp_up = INPUT(type=INPUT_MOUSE)
        inp_up.union.mi = MOUSEINPUT(dx=0, dy=0, mouseData=0, dwFlags=MOUSEEVENTF_LEFTUP, time=0, dwExtraInfo=0)

        user32.SendInput(1, ctypes.byref(inp_down), ctypes.sizeof(INPUT))
        time.sleep(0.03)
        user32.SendInput(1, ctypes.byref(inp_up), ctypes.sizeof(INPUT))
        return True

    @classmethod
    def mouse_double_click(cls, x: Optional[int] = None, y: Optional[int] = None) -> bool:
        """Dispatches two rapid left mouse clicks."""
        if not cls.is_available():
            return False
        cls.mouse_click(x, y)
        time.sleep(0.05)
        cls.mouse_click(x, y)
        return True

    @classmethod
    def mouse_right_click(cls, x: Optional[int] = None, y: Optional[int] = None) -> bool:
        """Dispatches a right mouse click."""
        if not cls.is_available():
            return False
        user32 = ctypes.windll.user32
        if x is not None and y is not None:
            user32.SetCursorPos(int(x), int(y))

        inp_down = INPUT(type=INPUT_MOUSE)
        inp_down.union.mi = MOUSEINPUT(dx=0, dy=0, mouseData=0, dwFlags=MOUSEEVENTF_RIGHTDOWN, time=0, dwExtraInfo=0)

        inp_up = INPUT(type=INPUT_MOUSE)
        inp_up.union.mi = MOUSEINPUT(dx=0, dy=0, mouseData=0, dwFlags=MOUSEEVENTF_RIGHTUP, time=0, dwExtraInfo=0)

        user32.SendInput(1, ctypes.byref(inp_down), ctypes.sizeof(INPUT))
        time.sleep(0.03)
        user32.SendInput(1, ctypes.byref(inp_up), ctypes.sizeof(INPUT))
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
        user32.SendInput(1, ctypes.byref(inp), ctypes.sizeof(INPUT))
        return True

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
            user32.EmptyClipboard()
            user32.SetClipboardData(CF_UNICODETEXT, h_global)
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
            hdc_mem = gdi32.CreateCompatibleDC(hdc_screen)
            hbmp = gdi32.CreateCompatibleBitmap(hdc_screen, width, height)
            h_old_bmp = gdi32.SelectObject(hdc_mem, hbmp)

            # Copy screen pixels to bitmap
            SRCCOPY = 0x00CC0020
            gdi32.BitBlt(hdc_mem, 0, 0, width, height, hdc_screen, 0, 0, SRCCOPY)

            # Retrieve bitmap bits into byte buffer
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
            gdi32.GetDIBits(hdc_mem, hbmp, 0, height, buf, ctypes.byref(bih), 0)

            # Clean up GDI handles
            gdi32.SelectObject(hdc_mem, h_old_bmp)
            gdi32.DeleteObject(hbmp)
            gdi32.DeleteDC(hdc_mem)
            user32.ReleaseDC(0, hdc_screen)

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

            # If path ends in .png, we can save BMP bytes or adjust path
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
