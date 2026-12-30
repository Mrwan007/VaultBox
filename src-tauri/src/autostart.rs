//! Windows "start at sign-in" registration (desktop only).
//!
//! The toggle is machine-local: it only writes/deletes a single value
//! (`VaultBox`) under the current user's Run key
//! (`HKCU\Software\Microsoft\Windows\CurrentVersion\Run`). No other registry
//! values, scheduled tasks, services or system settings are touched, and the
//! setting is never stored inside the vault (so it is not synced to a phone).
//! When launched with `--autostart`, VaultBox starts hidden in the tray.

use serde_json::{json, Value};

pub const AUTOSTART_ARG: &str = "--autostart";
pub const RUN_SUBKEY: &str = r"Software\Microsoft\Windows\CurrentVersion\Run";
pub const VALUE_NAME: &str = "VaultBox";

/// True when this process was started by Windows at sign-in.
pub fn is_autostart_launch() -> bool {
    std::env::args()
        .skip(1)
        .any(|a| a.eq_ignore_ascii_case(AUTOSTART_ARG))
}

/// The command line stored in the Run key for a given executable path.
pub fn startup_command(exe: &str) -> String {
    format!("\"{}\" {AUTOSTART_ARG}", exe.trim())
}

fn norm_path(s: &str) -> String {
    s.trim()
        .trim_matches('"')
        .replace('/', "\\")
        .to_ascii_lowercase()
}

/// Extract the executable path from a Run value (quoted or unquoted).
fn exe_from_command(cmd: &str) -> Option<String> {
    let trimmed = cmd.trim();
    if trimmed.is_empty() {
        return None;
    }
    if let Some(rest) = trimmed.strip_prefix('"') {
        let end = rest.find('"')?;
        let p = &rest[..end];
        if p.is_empty() {
            None
        } else {
            Some(p.to_string())
        }
    } else {
        // Unquoted path (no spaces): split before the first " -" / " --" arg.
        let cut = trimmed
            .find(" --")
            .or_else(|| trimmed.find(" -"))
            .unwrap_or(trimmed.len());
        let p = trimmed[..cut].trim();
        if p.is_empty() {
            None
        } else {
            Some(p.to_string())
        }
    }
}

/// Whether a stored Run value launches exactly `exe` with `--autostart`.
pub fn command_matches_exe(cmd: &str, exe: &str) -> bool {
    let has_arg = cmd
        .split_whitespace()
        .any(|a| a.eq_ignore_ascii_case(AUTOSTART_ARG));
    if !has_arg {
        return false;
    }
    match exe_from_command(cmd) {
        Some(p) => norm_path(&p) == norm_path(exe),
        None => false,
    }
}

fn current_exe_string() -> Result<String, String> {
    let p = std::env::current_exe().map_err(|e| format!("无法确定 VaultBox.exe 路径: {e}"))?;
    let s = p.to_string_lossy().to_string();
    Ok(s.strip_prefix(r"\\?\").unwrap_or(&s).to_string())
}

// ---------------------------------------------------------------------------
// Windows registry layer
// ---------------------------------------------------------------------------

#[cfg(windows)]
mod winreg {
    use windows_sys::Win32::Foundation::{
        ERROR_FILE_NOT_FOUND, ERROR_SUCCESS,
    };
    use windows_sys::Win32::System::Registry::{
        RegCloseKey, RegCreateKeyExW, RegDeleteValueW, RegOpenKeyExW, RegQueryValueExW,
        RegSetValueExW, HKEY, HKEY_CURRENT_USER, KEY_QUERY_VALUE, KEY_SET_VALUE,
        REG_OPTION_NON_VOLATILE, REG_SZ,
    };

    fn wide(s: &str) -> Vec<u16> {
        s.encode_utf16().chain(std::iter::once(0)).collect()
    }

    pub fn get_value(subkey: &str, name: &str) -> Result<Option<String>, String> {
        unsafe {
            let mut hkey: HKEY = std::ptr::null_mut();
            let wsub = wide(subkey);
            let rc = RegOpenKeyExW(
                HKEY_CURRENT_USER,
                wsub.as_ptr(),
                0,
                KEY_QUERY_VALUE,
                &mut hkey,
            );
            if rc == ERROR_FILE_NOT_FOUND {
                return Ok(None);
            }
            if rc != ERROR_SUCCESS || hkey.is_null() {
                return Err(format!("打开注册表启动项失败（错误码 {rc}）"));
            }
            let wname = wide(name);
            let mut size: u32 = 0;
            let rc = RegQueryValueExW(
                hkey,
                wname.as_ptr(),
                std::ptr::null(),
                std::ptr::null_mut(),
                std::ptr::null_mut(),
                &mut size,
            );
            if rc == ERROR_FILE_NOT_FOUND {
                RegCloseKey(hkey);
                return Ok(None);
            }
            if rc != ERROR_SUCCESS || size == 0 {
                RegCloseKey(hkey);
                return Err(format!("读取注册表启动项失败（错误码 {rc}）"));
            }
            let mut buf = vec![0u8; size as usize];
            let rc = RegQueryValueExW(
                hkey,
                wname.as_ptr(),
                std::ptr::null(),
                std::ptr::null_mut(),
                buf.as_mut_ptr(),
                &mut size,
            );
            RegCloseKey(hkey);
            if rc != ERROR_SUCCESS {
                return Err(format!("读取注册表启动项失败（错误码 {rc}）"));
            }
            let units: Vec<u16> = buf
                .chunks_exact(2)
                .map(|c| u16::from_le_bytes([c[0], c[1]]))
                .collect();
            let len = units.iter().position(|&c| c == 0).unwrap_or(units.len());
            Ok(Some(String::from_utf16_lossy(&units[..len])))
        }
    }

    pub fn set_value(subkey: &str, name: &str, value: &str) -> Result<(), String> {
        unsafe {
            let mut hkey: HKEY = std::ptr::null_mut();
            let mut disp: u32 = 0;
            let wsub = wide(subkey);
            let rc = RegCreateKeyExW(
                HKEY_CURRENT_USER,
                wsub.as_ptr(),
                0,
                std::ptr::null(),
                REG_OPTION_NON_VOLATILE,
                KEY_SET_VALUE,
                std::ptr::null(),
                &mut hkey,
                &mut disp,
            );
            if rc != ERROR_SUCCESS || hkey.is_null() {
                return Err(format!("打开注册表启动项失败（错误码 {rc}）"));
            }
            let wname = wide(name);
            let wval = wide(value);
            let bytes = wval.len() * 2;
            let rc = RegSetValueExW(
                hkey,
                wname.as_ptr(),
                0,
                REG_SZ,
                wval.as_ptr() as *const u8,
                bytes as u32,
            );
            RegCloseKey(hkey);
            if rc != ERROR_SUCCESS {
                return Err(format!("写入注册表启动项失败（错误码 {rc}）"));
            }
            Ok(())
        }
    }

    pub fn delete_value(subkey: &str, name: &str) -> Result<(), String> {
        unsafe {
            let mut hkey: HKEY = std::ptr::null_mut();
            let wsub = wide(subkey);
            let rc = RegOpenKeyExW(
                HKEY_CURRENT_USER,
                wsub.as_ptr(),
                0,
                KEY_SET_VALUE,
                &mut hkey,
            );
            if rc == ERROR_FILE_NOT_FOUND {
                return Ok(());
            }
            if rc != ERROR_SUCCESS || hkey.is_null() {
                return Err(format!("打开注册表启动项失败（错误码 {rc}）"));
            }
            let wname = wide(name);
            let rc = RegDeleteValueW(hkey, wname.as_ptr());
            RegCloseKey(hkey);
            if rc == ERROR_SUCCESS || rc == ERROR_FILE_NOT_FOUND {
                Ok(())
            } else {
                Err(format!("移除注册表启动项失败（错误码 {rc}）"))
            }
        }
    }
}

// ---------------------------------------------------------------------------
// Public API (used by Tauri commands and tests)
// ---------------------------------------------------------------------------

/// Current autostart state for the running executable.
pub fn status() -> Value {
    let exe = current_exe_string().unwrap_or_default();
    #[cfg(windows)]
    {
        match winreg::get_value(RUN_SUBKEY, VALUE_NAME) {
            Ok(Some(value)) => json!({
                "supported": true,
                "enabled": command_matches_exe(&value, &exe),
                "value": value,
                "exePath": exe,
            }),
            Ok(None) => json!({
                "supported": true,
                "enabled": false,
                "value": "",
                "exePath": exe,
            }),
            Err(e) => json!({
                "supported": true,
                "enabled": false,
                "value": "",
                "exePath": exe,
                "error": e,
            }),
        }
    }
    #[cfg(not(windows))]
    {
        json!({
            "supported": false,
            "enabled": false,
            "value": "",
            "exePath": exe,
            "error": "开机自启仅支持 Windows 桌面版",
        })
    }
}

/// Turn autostart on (writes the Run value for the current exe) or off
/// (deletes only the `VaultBox` value).
pub fn set_enabled(enabled: bool) -> Result<Value, String> {
    #[cfg(windows)]
    {
        if enabled {
            let exe = current_exe_string()?;
            winreg::set_value(RUN_SUBKEY, VALUE_NAME, &startup_command(&exe))?;
        } else {
            winreg::delete_value(RUN_SUBKEY, VALUE_NAME)?;
        }
        Ok(status())
    }
    #[cfg(not(windows))]
    {
        let _ = enabled;
        Err("开机自启仅支持 Windows 桌面版".to_string())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn startup_command_quotes_exe_and_adds_flag() {
        assert_eq!(
            startup_command(r"C:\Apps\VaultBox.exe"),
            "\"C:\\Apps\\VaultBox.exe\" --autostart"
        );
    }

    #[test]
    fn command_matches_exe_handles_quotes_slashes_case_and_args() {
        let exe = r"C:\Apps\VaultBox.exe";
        assert!(command_matches_exe(
            "\"C:\\Apps\\VaultBox.exe\" --autostart",
            exe
        ));
        assert!(command_matches_exe(
            "\"c:/apps/vaultbox.exe\" --autostart --other",
            exe
        ));
        assert!(!command_matches_exe("\"C:\\Apps\\VaultBox.exe\"", exe));
        assert!(!command_matches_exe(
            "\"C:\\Other\\VaultBox.exe\" --autostart",
            exe
        ));
        assert!(!command_matches_exe("", exe));
        // Unquoted path without spaces.
        assert!(command_matches_exe(
            r"C:\Apps\VaultBox.exe --autostart",
            exe
        ));
    }

    #[test]
    fn launch_flag_detection() {
        // Simulated argument checks mirroring is_autostart_launch().
        assert!("--autostart".eq_ignore_ascii_case(AUTOSTART_ARG));
        assert!(!"--autostart=1".eq_ignore_ascii_case(AUTOSTART_ARG));
    }

    #[cfg(windows)]
    #[test]
    fn registry_roundtrip_with_isolated_value_name() {
        let name = format!("VaultBoxTest-{}", uuid::Uuid::new_v4());
        assert_eq!(winreg::get_value(RUN_SUBKEY, &name).unwrap(), None);
        let exe = r"C:\Apps\VaultBox.exe";
        winreg::set_value(RUN_SUBKEY, &name, &startup_command(exe)).unwrap();
        let got = winreg::get_value(RUN_SUBKEY, &name).unwrap().unwrap();
        assert!(command_matches_exe(&got, exe));
        // Overwrite and delete; nothing else in the Run key is touched.
        winreg::set_value(RUN_SUBKEY, &name, "\"D:\\Old\\VaultBox.exe\" --autostart").unwrap();
        assert!(!command_matches_exe(
            &winreg::get_value(RUN_SUBKEY, &name).unwrap().unwrap(),
            exe
        ));
        winreg::delete_value(RUN_SUBKEY, &name).unwrap();
        assert_eq!(winreg::get_value(RUN_SUBKEY, &name).unwrap(), None);
        // Deleting again is harmless.
        winreg::delete_value(RUN_SUBKEY, &name).unwrap();
    }
}
