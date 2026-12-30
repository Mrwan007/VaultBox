// Local patched copy of webview2-com-sys 0.39.1 (MIT).
// Upstream links `WebView2Loader.dll` as an import library on GNU targets,
// which forces Windows to load the DLL before Rust `setup()` can run.
// Here the 5 WebView2 entry points are resolved at runtime via LoadLibraryW +
// GetProcAddress, allowing VaultBox.exe to extract and load its embedded DLL
// before the first WebView2 call. MSVC targets keep upstream's static link.

#[cfg(not(target_env = "msvc"))]
#[macro_use]
mod dyn_entry {
    macro_rules! link {
        ("webview2loader" "system" fn $name:ident($($arg:ident : $ty:ty),*) -> $ret:ty) => {
            #[inline]
            unsafe fn $name($($arg: $ty),*) -> $ret {
                type FnPtr = unsafe extern "system" fn($($ty),*) -> $ret;
                static SLOT: std::sync::OnceLock<FnPtr> = std::sync::OnceLock::new();
                let f = SLOT.get_or_init(|| {
                    unsafe extern "system" {
                        fn LoadLibraryW(lpLibFileName: *const u16) -> isize;
                        fn GetProcAddress(hModule: isize, lpProcName: *const u8) -> isize;
                    }
                    use std::ffi::OsStr;
                    use std::os::windows::ffi::OsStrExt;
                    let name: Vec<u16> = OsStr::new("WebView2Loader.dll")
                        .encode_wide()
                        .chain(std::iter::once(0))
                        .collect();
                    let module = LoadLibraryW(name.as_ptr());
                    assert!(module != 0, "无法加载 WebView2Loader.dll");
                    let proc = GetProcAddress(module, concat!(stringify!($name), "\0").as_ptr());
                    assert!(proc != 0, "无法定位 WebView2 入口点 {}", stringify!($name));
                    std::mem::transmute::<isize, FnPtr>(proc)
                });
                f($($arg),*)
            }
        };
    }
}

#[cfg(target_env = "msvc")]
#[macro_use]
mod dyn_entry {
    macro_rules! link {
        ($library:literal $abi:literal fn $($function:tt)*) => {
            ::windows_core::link!($library $abi fn $($function)*);
        };
    }
}

#[allow(
    non_snake_case,
    non_upper_case_globals,
    non_camel_case_types,
    dead_code,
    clippy::all
)]
pub mod Microsoft {
    pub mod Web {
        pub mod WebView2 {
            pub mod Win32 {
                mod windows_core {
                    pub(crate) use ::windows_core::*;
                }

                #[cfg(not(target_env = "msvc"))]
                include!("bindings.rs");
                #[cfg(target_env = "msvc")]
                include!("bindings_orig.rs");
            }
        }
    }
}

pub mod declared_interfaces;
