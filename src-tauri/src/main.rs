// Prevents an additional console window on Windows in release builds.
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

fn main() {
    // When Chrome/Edge launches this executable as the `com.vaultbox.autofill`
    // native-messaging host, it passes the extension origin as an argument
    // (`VaultBox.exe chrome-extension://<id>/`). Handle that headless stdio
    // proxy before Tauri/WebView2 is initialised; never show a window for it.
    if let Some(code) = vaultbox_lib::autofill::try_run_native_host() {
        std::process::exit(code);
    }
    // Started by "以管理员身份重新启动": wait for the old process to exit so
    // this instance can take over the autofill bridge pipe and bridge.json.
    vaultbox_lib::desktop::wait_for_previous_instance();
    vaultbox_lib::run()
}
